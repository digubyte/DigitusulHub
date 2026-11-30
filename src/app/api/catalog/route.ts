import { randomUUID } from "node:crypto";
import { z } from "zod";
import { apiRoute, HttpError, jsonOk, parseBody } from "@/core/http";
import { storeImage } from "@/core/storage/storage";
import { batchCandidates, downloadCatalogImage, productsByCodes, randomProducts, searchByTerms, type CatalogProduct } from "@/modules/flyer-studio/catalog/catalog";
import { brandLabel, dedupeVariants, groupTheme, planBatch, rankByHeuristic } from "@/modules/flyer-studio/domain/batch-plan";
import { recentlyUsedCodes } from "@/modules/flyer-studio/services/flyer-service";
import type { CurrentUser } from "@/core/auth/session";
import { aiStatus, catalogPickRelevant, catalogSearchTerms, curateBatch } from "@/modules/flyer-studio/ai/claude";
import { getPricingRule } from "@/modules/flyer-studio/services/brand-service";
import { applyPricingRule } from "@/modules/flyer-studio/domain/pricing";
import type { Product } from "@/modules/flyer-studio/domain/types";

const MAX = 24;
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("random"), count: z.number().int().min(1).max(MAX), category: z.string().max(120).optional(), exclude: z.array(z.string().max(40)).max(200).optional() }),
  z.object({ action: z.literal("codes"), codes: z.array(z.string().trim().min(1).max(40)).min(1).max(MAX) }),
  z.object({ action: z.literal("ai-search"), prompt: z.string().trim().min(3).max(500) }),
  z.object({ action: z.literal("import"), codes: z.array(z.string().trim().min(1).max(40)).min(1).max(MAX) }),
  z.object({
    action: z.literal("batch-plan"),
    category: z.string().max(120).optional(),
    term: z.string().trim().max(80).optional(),
    sizes: z.array(z.number().int().min(1).max(12)).min(1).max(8),
    brands: z.array(z.string().trim().max(60)).max(40).optional(),
    avoidDays: z.number().int().min(0).max(90).optional(),
    allowVariants: z.boolean().optional(),
  }),
  z.object({ action: z.literal("batch-brands"), category: z.string().max(120).optional(), term: z.string().trim().max(80).optional() }),
]);

/** Candidatos de uma categoria/palavra ficam 10 min em memória (marcas → montar lote sem buscar 2x). */
const candidateCache = new Map<string, { at: number; list: CatalogProduct[] }>();
async function cachedCandidates(opts: { category?: string; term?: string }) {
  const key = `${opts.category ?? ""}|${(opts.term ?? "").toLowerCase()}`;
  const hit = candidateCache.get(key);
  if (hit && Date.now() - hit.at < 600_000) return hit.list;
  const list = await batchCandidates(opts, 150);
  candidateCache.set(key, { at: Date.now(), list });
  if (candidateCache.size > 50) candidateCache.delete(candidateCache.keys().next().value!);
  return list;
}

/** Salva as fotos do site no armazenamento e devolve produtos com o preço da regra (calculado aqui). */
async function importProducts(user: CurrentUser, products: CatalogProduct[]) {
  const rule = await getPricingRule();
  const imageErrors: string[] = [];
  const out = await Promise.all(products.map(async (p): Promise<Product> => {
    let file: { id: string; width: number | null; height: number | null } | null = null;
    if (p.imageUrl) {
      try {
        file = await storeImage({ ownerId: user.id, data: await downloadCatalogImage(p.imageUrl), originalName: `${p.code}.img`, purpose: "product" });
      } catch {
        imageErrors.push(p.code);
      }
    }
    return {
      id: randomUUID(), code: p.code, name: p.name, priceCents: applyPricingRule(p.cardPriceCents, rule), cardPriceCents: p.cardPriceCents,
      priceFromRule: true, priceUncertain: false, origin: "site", sourceUrl: p.url, imageUrl: p.imageUrl ?? undefined,
      imageFileId: file?.id ?? null, imageWidth: file?.width ?? null, imageHeight: file?.height ?? null,
    };
  }));
  return { products: out, imageErrors };
}

/** Prévia com o valor final já calculado pela regra (para conferência antes de importar). */
async function withFinal(list: CatalogProduct[]) {
  const rule = await getPricingRule();
  return list.map((p) => ({ ...p, finalPriceCents: applyPricingRule(p.cardPriceCents, rule) }));
}

export const POST = apiRoute({ permission: "flyers.create" }, async ({ req, user }) => {
  const b = await parseBody(req, Body);

  if (b.action === "random") {
    // Evita repetir o que já saiu em flyers das últimas 2 semanas.
    const recent = await recentlyUsedCodes(14);
    const exclude = [...new Set([...(b.exclude ?? []), ...recent])].slice(0, 600);
    let list = await randomProducts(b.count, { categorySlug: b.category, exclude });
    if (list.length < b.count) list = [...list, ...(await randomProducts(b.count - list.length, { categorySlug: b.category, exclude: [...(b.exclude ?? []), ...list.map((p) => p.code)] }))];
    return jsonOk({ products: await withFinal(list) });
  }

  if (b.action === "batch-brands") {
    const list = await cachedCandidates({ category: b.category || undefined, term: b.term || undefined });
    const count = new Map<string, number>();
    list.forEach((p) => p.brand && count.set(p.brand, (count.get(p.brand) ?? 0) + 1));
    const brands = [...count.entries()].sort((a, c) => c[1] - a[1]).map(([brand, n]) => ({ brand, label: brandLabel(brand), count: n }));
    return jsonOk({ brands, found: list.length });
  }

  if (b.action === "codes") {
    const r = await productsByCodes(b.codes);
    return jsonOk({ products: await withFinal(r.products), notFound: r.notFound });
  }

  if (b.action === "ai-search") {
    if (!user.permissions.has("flyers.ai.use")) throw new HttpError(403, "Sem permissão para usar IA.");
    if (!aiStatus().enabled) throw new HttpError(501, "Busca com IA indisponível: IA generativa não configurada.");
    try {
      const ai = await catalogSearchTerms(b.prompt, MAX);
      const requested = Math.min(Math.max(1, Math.round(ai.quantidade || 12)), MAX);
      const terms = [...new Set(ai.termos.map((t) => t.trim()).filter(Boolean))].slice(0, 20);
      if (!terms.length) return jsonOk({ products: [], terms, note: "A IA não gerou termos de busca." });
      const groups = await searchByTerms(terms);
      const seen = new Set<string>();
      const candidates: CatalogProduct[] = [];
      for (let round = 0; candidates.length < 150; round++) {
        let any = false;
        for (const g of groups) {
          const p = g[round];
          if (!p) continue;
          any = true;
          if (!seen.has(p.code)) { seen.add(p.code); candidates.push(p); }
        }
        if (!any) break;
      }
      const picked = await catalogPickRelevant(b.prompt, requested, candidates);
      const byCode = new Map(candidates.map((c) => [c.code, c]));
      return jsonOk({ products: await withFinal(picked.map((c) => byCode.get(c)!).filter(Boolean)), terms });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      console.error("[catalog.ai-search]", e);
      throw new HttpError(502, "A busca com IA falhou. Tente novamente ou use o sorteio/códigos.");
    }
  }

  if (b.action === "batch-plan") {
    const total = b.sizes.reduce((x, y) => x + y, 0);
    if (total > 48) throw new HttpError(400, "Lote grande demais (máximo de 48 produtos).");
    let candidates = await cachedCandidates({ category: b.category || undefined, term: b.term || undefined });
    if (b.brands?.length) {
      const want = new Set(b.brands.map((x) => x.toLowerCase()));
      candidates = candidates.filter((p) => want.has(p.brand));
    }
    if (!candidates.length) throw new HttpError(404, "Nenhum produto com foto e estoque encontrado com esses filtros. Tente outra categoria, palavra ou marca.");

    // 1) Não repetir o que já saiu nos últimos dias (se faltar produto, os usados voltam no fim).
    const recent = await recentlyUsedCodes(b.avoidDays ?? 15);
    const fresh = candidates.filter((p) => !recent.has(p.code));
    const skippedRecent = candidates.length - fresh.length;
    const pool = fresh.length >= total ? fresh : [...fresh, ...candidates.filter((p) => recent.has(p.code))];
    // 2) Relevância própria (não a ordem do site) e sem variações do mesmo produto.
    let ranked = rankByHeuristic(pool.map((p, rank) => ({ ...p, rank })));
    let removedVariants = 0;
    if (!b.allowVariants) {
      const d = dedupeVariants(ranked);
      removedVariants = d.removed;
      ranked = d.kept.length >= total ? d.kept : [...d.kept, ...ranked.filter((p) => !d.kept.includes(p))];
      ranked = ranked.map((p, rank) => ({ ...p, rank }));
    }

    // 3) IA escolhe e agrupa por relevância comercial; sem IA (ou se falhar), regras próprias.
    let groups: { size: number; theme: string; products: typeof ranked }[] = [];
    let mode: "ia" | "regras" = "regras";
    let aiError: string | null = null;
    if (aiStatus().enabled) {
      try {
        const byCode = new Map(ranked.map((p) => [p.code, p]));
        const picks = await curateBatch(ranked.slice(0, 90), b.sizes, b.category ? `Categoria do site: ${b.category}` : `Palavra-chave: ${b.term}`);
        groups = picks.map((f, i) => {
          const products = f.codes.map((c) => byCode.get(c)!).filter(Boolean);
          return { size: b.sizes[i], theme: f.theme || groupTheme(products), products };
        });
        if (groups.some((g) => g.products.length)) mode = "ia";
      } catch (e) {
        console.error("[catalog.batch-plan.ai]", e);
        aiError = "A IA não respondeu; o lote foi montado pelas regras.";
      }
    }
    if (mode === "regras") groups = planBatch(ranked, b.sizes).flyers;
    const usedCodes = new Set(groups.flatMap((g) => g.products.map((p) => p.code)));
    const spare = ranked.filter((p) => !usedCodes.has(p.code));

    const { products, imageErrors } = await importProducts(user, groups.flatMap((g) => g.products));
    const byCode = new Map(products.map((p) => [p.code, p]));
    const rule = await getPricingRule();
    return jsonOk({
      flyers: groups.map((f) => ({ size: f.size, theme: f.theme, products: f.products.map((p) => byCode.get(p.code)!) })),
      spare: spare.slice(0, 60).map((p) => ({ code: p.code, name: p.name, imageUrl: p.imageUrl, finalPriceCents: applyPricingRule(p.cardPriceCents, rule) })),
      found: candidates.length,
      mode, aiError, skippedRecent, removedVariants,
      imageErrors,
    });
  }

  // import: os dados são buscados de novo no servidor (o cliente não define preços).
  const { products, notFound } = await productsByCodes(b.codes);
  const { products: out, imageErrors } = await importProducts(user, products);
  return jsonOk({ products: out, notFound, imageErrors });
});

/** Chamadas a serviços externos podem demorar (limite da função na Vercel). */
export const maxDuration = 60;
