"use client";
/* eslint-disable @next/next/no-img-element */
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Dices, Layers, RotateCcw, Search, Sparkles, Tag, Wand2, X } from "lucide-react";
import { api, Spinner } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/core/util";
import { CATEGORIES, SITE_LOGO, sealsFromKit } from "../domain/brand";
import { FORMATS, getFormat } from "../domain/formats";
import { formatPrice } from "../domain/product-format";
import { describeRule } from "../domain/pricing";
import { buildChatGptPrompt } from "../domain/chatgpt-prompt";
import { similarity } from "../domain/batch-plan";
import type { CategoryKey, LayoutOptions, Product } from "../domain/types";
import { defaultLayout } from "./layout-options";
import { brandFromContext, type StudioContext } from "./studio-types";
import type { ChatGptFlyer } from "./chatgpt-flyer";
import { ChatGptBatchView } from "./chatgpt-views";
import { FlyersHeader } from "./flyers-header";
import { Chips, SealsPicker, Section } from "./create-flyers";

interface Spare { code: string; name: string; imageUrl: string | null; finalPriceCents: number }
interface Group { theme: string; products: Product[] }
const MAIN_FORMATS = ["ig-stories", "ig-feed", "ig-square"];

/**
 * Lote do dia: escolhe uma categoria (ou palavra) do site, a plataforma separa os
 * produtos por afinidade nos flyers (ex.: 3 com 6 produtos e 3 com 1) e entrega um
 * prompt pronto por flyer, com o logo e as fotos como imagens de referência.
 */
export function BatchDay({ ctx }: { ctx: StudioContext }) {
  const toast = useToast();
  const [source, setSource] = useState<"categoria" | "palavra">("palavra");
  const [category, setCategory] = useState("");
  const [catFilter, setCatFilter] = useState("");
  const [term, setTerm] = useState("");
  const [multiCount, setMultiCount] = useState(3);
  const [multiSize, setMultiSize] = useState(6);
  const [singleCount, setSingleCount] = useState(3);
  const [formatKey, setFormatKey] = useState("ig-stories");
  const [layout, setLayout] = useState<LayoutOptions>({ ...defaultLayout(), headline: "" });
  const [extra, setExtra] = useState("");
  const allSeals = useMemo(() => sealsFromKit(ctx.brandKit.approvedPhrases), [ctx.brandKit.approvedPhrases]);
  const [seals, setSeals] = useState<string[]>(allSeals);
  const [brands, setBrands] = useState<{ brand: string; label: string; count: number }[] | null>(null);
  const [brandSel, setBrandSel] = useState<string[]>([]);
  const [avoidDays, setAvoidDays] = useState(15);
  const [allowVariants, setAllowVariants] = useState(false);
  const [planInfo, setPlanInfo] = useState<string | null>(null);
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [spare, setSpare] = useState<Spare[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<ChatGptFlyer[] | null>(null);
  const [batchId, setBatchId] = useState<string | null>(null);
  const planRef = useRef<HTMLDivElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  const sizes = useMemo(() => [...Array(multiCount).fill(multiSize), ...Array(singleCount).fill(1)] as number[], [multiCount, multiSize, singleCount]);
  const total = sizes.reduce((a, b) => a + b, 0);
  const catLabel = ctx.siteCategories.find((c) => c.slug === category)?.label ?? "";
  const segment = source === "categoria" ? catLabel : term.trim();
  const fold = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const cats = ctx.siteCategories.filter((c) => !catFilter.trim() || fold(c.label).includes(fold(catFilter.trim())));
  const fmt = getFormat(formatKey)!;
  const [useStyle, setUseStyle] = useState(false);
  const cat = CATEGORIES.find((c) => c.key === layout.category)!;
  const styleLabel = useStyle ? cat.label : "Estilo livre";

  // Marcas da categoria/palavra escolhida (carregadas ao escolher).
  const sourceKey = source === "categoria" ? category : term.trim();
  useEffect(() => { setBrands(null); setBrandSel([]); }, [source, sourceKey]);
  useEffect(() => {
    if (source !== "categoria" || !category) return;
    void loadBrands();
  }, [source, category]); // eslint-disable-line react-hooks/exhaustive-deps
  async function loadBrands() {
    if (source === "palavra" && term.trim().length < 2) { toast.error("Digite uma palavra-chave."); return; }
    setBusy("brands");
    try {
      const r = await api<{ brands: { brand: string; label: string; count: number }[]; found: number }>("/api/catalog", { method: "POST", json: { action: "batch-brands", ...(source === "categoria" ? { category } : { term: term.trim() }) } });
      setBrands(r.brands);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  }

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try { await fn(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  }

  function setStyle(c: CategoryKey) {
    const prev = CATEGORIES.find((x) => x.key === layout.category)?.defaultHeadline;
    setLayout({ ...layout, category: c, headline: layout.headline === prev ? "" : layout.headline });
  }

  const build = () => run("plan", async () => {
    if (source === "categoria" && !category) { toast.error("Escolha uma categoria do site."); return; }
    if (source === "palavra" && term.trim().length < 2) { toast.error("Digite uma palavra-chave."); return; }
    const r = await api<{ flyers: Group[]; spare: Spare[]; found: number; imageErrors: string[]; mode: "ia" | "regras"; aiError: string | null; skippedRecent: number; removedVariants: number }>("/api/catalog", {
      method: "POST",
      json: { action: "batch-plan", sizes, brands: brandSel, avoidDays, allowVariants, ...(source === "categoria" ? { category } : { term: term.trim() }) },
    });
    setPlanInfo([
      r.mode === "ia" ? "Produtos escolhidos e agrupados pela IA por relevância." : r.aiError ?? "Relevância pelas regras da plataforma (estoque, lançamentos e valor).",
      r.skippedRecent ? `${r.skippedRecent} usados nos últimos ${avoidDays} dias ficaram de fora.` : "",
      r.removedVariants ? `${r.removedVariants} variações repetidas (cor/aroma/tamanho) removidas.` : "",
    ].filter(Boolean).join(" "));
    setGroups(r.flyers.map((f) => ({ theme: f.theme, products: f.products })));
    setSpare(r.spare);
    setResult(null);
    const got = r.flyers.reduce((s, f) => s + f.products.length, 0);
    if (got < total) toast.info(`Só ${got} produtos com foto e estoque nessa busca; alguns flyers ficaram menores.`);
    else toast.success(`${r.flyers.length} flyers montados com ${got} produtos (de ${r.found} encontrados).`);
    setTimeout(() => planRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  });

  /** Troca um produto pelo reserva mais parecido com o resto do flyer. */
  const swap = (gi: number, pi: number) => run(`swap-${gi}-${pi}`, async () => {
    if (!groups) return;
    const g = groups[gi];
    const others = g.products.filter((_, i) => i !== pi);
    const ref = others.length ? others : [g.products[pi]];
    const ranked = [...spare].sort((a, b) =>
      ref.reduce((s, p) => s + similarity(b.name, p.name), 0) - ref.reduce((s, p) => s + similarity(a.name, p.name), 0));
    const pick = ranked[0];
    if (!pick) { toast.info("Não há mais produtos reservas nessa busca."); return; }
    const r = await api<{ products: Product[] }>("/api/catalog", { method: "POST", json: { action: "import", codes: [pick.code] } });
    const np = r.products[0];
    if (!np) return;
    setSpare((s) => s.filter((x) => x.code !== pick.code));
    setGroups((gs) => gs!.map((x, i) => (i !== gi ? x : { ...x, products: x.products.map((p, j) => (j === pi ? np : p)) })));
  });

  const remove = (gi: number, pi: number) => setGroups((gs) => gs!.map((x, i) => (i !== gi ? x : { ...x, products: x.products.filter((_, j) => j !== pi) })));

  const generate = () => run("generate", async () => {
    if (!groups) return;
    const valid = groups.filter((g) => g.products.length > 0);
    const brand = brandFromContext(ctx, layout.mascotFileId);
    const hasMascot = layout.showMascot && ctx.brandKit.mascots.length > 0;
    const date = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" }).format(new Date());
    const base = `${segment || (useStyle ? cat.label : "Flyers")} · ${date}`;
    const drafts = valid.map((g, i) => ({
      name: `${base} · ${i + 1}/${valid.length}${g.products.length === 1 ? " (destaque)" : ""}`,
      products: g.products,
      prompt: buildChatGptPrompt({
        category: layout.category, formatKey, width: fmt.width, height: fmt.height, headline: layout.headline, subheadline: layout.subheadline, footerText: layout.footerText,
        segment: segment || undefined, products: g.products, colors: brand.colors, fonts: brand.fonts, emphasis: layout.emphasis, freeStyle: !useStyle,
        hasLogo: true, logoUrl: SITE_LOGO.siteUrl, seals, hasMascot, theme: g.theme,
        extraInstructions: extra, batch: valid.length > 1 ? { index: i, total: valid.length } : undefined,
      }),
    }));
    const r = await api<{ ids: string[]; batchId: string | null }>("/api/flyers/chatgpt", {
      method: "POST",
      json: { campaign: segment || null, formatKey, width: fmt.width, height: fmt.height, layoutConfig: layout, flyers: drafts },
    });
    setBatchId(r.batchId);
    setResult(drafts.map((d, i) => ({ id: r.ids[i], name: d.name, products: d.products, prompt: d.prompt, resultFileId: null, width: fmt.width, height: fmt.height, formatKey, canEdit: true, layout })));
    toast.success(`${drafts.length} prompts prontos e salvos no histórico.`);
    setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  });

  function restart() {
    setGroups(null); setSpare([]); setResult(null);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const num = (v: number, set: (n: number) => void, min: number, max: number, label: string) => (
    <input type="number" min={min} max={max} aria-label={label} className="input w-16 text-center" value={v} onChange={(e) => set(Math.max(min, Math.min(max, Number(e.target.value) || min)))} />
  );

  return (
    <div className="space-y-6">
      <div className="-mb-2"><FlyersHeader active="lote" subtitle="Os 6 flyers do dia em poucos cliques." /></div>

      <Section n={1} title="O que você quer divulgar hoje?" subtitle="Digite um tema e o Hub separa os produtos com foto e estoque.">
        <div className="grid gap-5 lg:grid-cols-[1.3fr_1fr]">
          <div className="space-y-3">
            <div className="flex gap-0.5 self-start rounded-lg bg-zinc-100 p-0.5">
              {([["palavra", "Tema", Search], ["categoria", "Categoria do site", Tag]] as const).map(([k, l, I]) => (
                <button key={k} onClick={() => setSource(k)} className={cn("flex flex-1 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-[13px] font-medium", source === k ? "bg-surface text-ink shadow-card" : "text-zinc-500 hover:text-ink")}><I className="h-3.5 w-3.5" />{l}</button>
              ))}
            </div>
            {source === "categoria" ? (
              <div className="space-y-2">
                {catLabel ? (
                  <div className="flex items-center gap-2 rounded-xl border border-brand-300 bg-brand-50 px-3 py-2">
                    <Check className="h-4 w-4 shrink-0 text-brand-600" />
                    <p className="flex-1 text-sm"><span className="text-zinc-500">Categoria:</span> <strong className="text-brand-700">{catLabel}</strong></p>
                    <button className="btn-ghost btn-sm" onClick={() => { setCategory(""); setCatFilter(""); }}>Trocar</button>
                  </div>
                ) : (
                  <>
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                      <input className="input pl-9" placeholder="Buscar categoria (ex.: mouse, limpeza, papel)" value={catFilter} onChange={(e) => setCatFilter(e.target.value)} aria-label="Buscar categoria do site" />
                    </div>
                    <div className="thin-scroll flex max-h-52 flex-wrap gap-1.5 overflow-y-auto rounded-xl border border-zinc-200 p-2" role="listbox" aria-label="Categorias do site">
                      {cats.map((c) => (
                        <button key={c.slug} type="button" role="option" aria-selected={category === c.slug} onClick={() => setCategory(c.slug)}
                          className="rounded-lg border border-zinc-200 bg-surface px-2.5 py-1 text-[13px] text-zinc-600 transition-colors hover:border-brand-300 hover:bg-brand-50 hover:text-brand-700">
                          {c.label}
                        </button>
                      ))}
                      {cats.length === 0 && <p className="p-2 text-xs text-zinc-500">Nenhuma categoria com esse nome. Tente a aba “Palavra-chave”.</p>}
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="flex gap-2">
                  <input className="input h-11 text-[15px]" autoFocus placeholder="Ex.: gamer, café, limpeza, sublimação" value={term} onChange={(e) => setTerm(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !busy && build()} />
                  <button className="btn-secondary h-11 shrink-0" onClick={loadBrands} disabled={!!busy || term.trim().length < 2} title="Ver as marcas encontradas para filtrar">{busy === "brands" ? <Spinner /> : <Tag className="h-4 w-4" />}Marcas</button>
                </div>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {["gamer", "fone", "caixa de som", "café", "limpeza", "papel A4", "sublimação", "escritório"].map((t) => (
                    <button key={t} type="button" onClick={() => setTerm(t)} className={cn("rounded-full border px-2.5 py-0.5 text-[12px] transition-colors", term === t ? "border-brand-300 bg-brand-50 text-brand-700" : "border-zinc-200 text-zinc-500 hover:border-zinc-300 hover:text-ink")}>{t}</button>
                  ))}
                </div>
              </div>
            )}
            {(busy === "brands" || brands) && (
              <div className="space-y-1.5">
                <p className="label">Marcas <span className="font-normal text-zinc-400">(opcional — nenhuma marcada = todas)</span></p>
                {busy === "brands" ? <p className="flex items-center gap-2 text-xs text-zinc-500"><Spinner />Carregando marcas…</p> : brands && brands.length === 0 ? <p className="text-xs text-zinc-500">Nenhum produto com foto e estoque nessa busca.</p> : (
                  <div className="thin-scroll flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
                    {brands!.map((m) => {
                      const on = brandSel.includes(m.brand);
                      return (
                        <button key={m.brand} type="button" role="checkbox" aria-checked={on} onClick={() => setBrandSel(on ? brandSel.filter((x) => x !== m.brand) : [...brandSel, m.brand])}
                          className={cn("rounded-lg border px-2.5 py-1 text-[13px] transition-colors", on ? "border-brand-600 bg-brand-600 text-white" : "border-zinc-200 bg-surface text-zinc-600 hover:border-brand-300")}>
                          {m.label} <span className={on ? "text-white/70" : "text-zinc-400"}>{m.count}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="space-y-3 rounded-xl border border-zinc-200 p-4">
            <p className="text-sm font-medium">Flyers do dia</p>
            <div className="flex flex-wrap items-center gap-2 text-sm">{num(multiCount, setMultiCount, 0, 6, "Quantidade de flyers com vários produtos")}<span>flyers com</span>{num(multiSize, setMultiSize, 2, 12, "Produtos por flyer")}<span>produtos</span></div>
            <div className="flex flex-wrap items-center gap-2 text-sm">{num(singleCount, setSingleCount, 0, 6, "Quantidade de flyers de destaque")}<span>flyers de destaque (1 produto)</span></div>
            <p className="text-xs text-zinc-500">Total: {sizes.length} flyers · {total} produtos.</p>
            <div className="space-y-2 border-t border-zinc-100 pt-3 text-sm">
              <label className="flex flex-wrap items-center gap-2">Não repetir produtos usados nos últimos {num(avoidDays, setAvoidDays, 0, 90, "Dias sem repetir produtos")} dias</label>
              <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand-600" checked={allowVariants} onChange={(e) => setAllowVariants(e.target.checked)} />Permitir variações do mesmo produto (cores, aromas)</label>
              <p className={cn("flex items-start gap-1.5 text-xs", ctx.aiEnabled ? "text-brand-700" : "text-zinc-500")}><Sparkles className="mt-0.5 h-3 w-3 shrink-0" />{ctx.aiEnabled ? "Relevância escolhida pela IA." : "IA não configurada: relevância pelas regras da plataforma (estoque, lançamentos e valor)."}</p>
            </div>
          </div>
        </div>

        <details className="group mt-5 rounded-xl border border-zinc-200">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm">
            <span className="font-medium">Mais opções</span>
            <span className="truncate text-zinc-500">· {fmt.label.replace("Instagram ", "")} · {styleLabel} · {seals.length} selos{layout.headline ? ` · título "${layout.headline}"` : ""}</span>
            <span className="ml-auto text-xs text-zinc-400 group-open:hidden">mostrar</span><span className="ml-auto hidden text-xs text-zinc-400 group-open:inline">esconder</span>
          </summary>
        <div className="space-y-4 border-t border-zinc-100 p-4">
          <Chips label="Formato" value={formatKey} onChange={setFormatKey} options={[...FORMATS.filter((f) => MAIN_FORMATS.includes(f.key)), ...FORMATS.filter((f) => !MAIN_FORMATS.includes(f.key) && !f.customizable)].map((f) => ({ value: f.key, label: f.label.replace("Instagram ", "").replace(/^./, (c) => c.toUpperCase()), hint: f.hint }))} />
          <Chips label="Estilo (opcional)" value={useStyle ? layout.category : ""} onChange={(v) => { setUseStyle(!!v); if (v) setStyle(v as CategoryKey); }} options={[{ value: "", label: "Livre", hint: "O ChatGPT escolhe o clima a partir dos produtos" }, ...CATEGORIES.map((c) => ({ value: c.key, label: c.label }))]} />
          <SealsPicker all={allSeals} value={seals} onChange={setSeals} />
          <div className="grid gap-4 sm:grid-cols-2">
            <label><span className="label">Título dos flyers <span className="font-normal text-zinc-400">(opcional)</span></span><input className="input" maxLength={80} placeholder="Vazio = o ChatGPT cria uma chamada curta sobre os produtos" value={layout.headline} onChange={(e) => setLayout({ ...layout, headline: e.target.value })} /></label>
            <label><span className="label">Instruções extras (opcional)</span><input className="input" maxLength={1500} placeholder="Ex.: clima de setup gamer, luzes neon" value={extra} onChange={(e) => setExtra(e.target.value)} /></label>
          </div>
          <p className="text-xs text-zinc-500">Preço: {describeRule(ctx.pricingRule).toLowerCase()} · nunca usa o valor PIX.</p>
        </div>
        </details>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button className="btn-accent h-11 px-5 text-[15px]" onClick={build} disabled={!!busy || sizes.length === 0}>{busy === "plan" ? <Spinner /> : <Layers className="h-4 w-4" />}{groups ? "Montar de novo" : "Montar lote"}</button>
          {busy === "plan" && <span className="text-xs text-zinc-500">Buscando no site e baixando as fotos… pode levar alguns segundos.</span>}
        </div>
      </Section>

      {groups && (
        <div ref={planRef} className="scroll-mt-20">
          <Section n={2} title="Confira o lote" subtitle={`${planInfo ? planInfo + " " : ""}Troque (dado) ou remova o que não fizer sentido. Os preços já estão com a regra aplicada.`}
            aside={<span className="text-xs text-zinc-500">{spare.length} produtos reservas</span>}>
            <div className="grid gap-3 lg:grid-cols-2">
              {groups.map((g, gi) => (
                <div key={gi} className={cn("rounded-xl border border-zinc-200", g.products.length === 1 && "lg:col-span-1")}>
                  <div className="flex items-center gap-2 border-b border-zinc-100 px-3 py-2.5">
                    <span className="flex h-6 w-6 items-center justify-center rounded-md bg-brand-50 text-[11px] font-semibold text-brand-700">{gi + 1}</span>
                    <p className="flex-1 text-sm font-medium">{g.products.length === 1 ? "Destaque" : `${g.products.length} produtos`}{g.theme && g.products.length > 1 ? <span className="font-normal text-zinc-500"> · {g.theme}</span> : null}</p>
                  </div>
                  <ul className="divide-y divide-zinc-100">
                    {g.products.map((p, pi) => (
                      <li key={p.id} className="flex items-center gap-3 px-3 py-2">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white">{p.imageFileId ? <img src={`/api/files/${p.imageFileId}`} alt="" className="max-h-full max-w-full object-contain" /> : <span className="text-[9px] text-zinc-400">sem foto</span>}</div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] font-medium">{p.name}</p>
                          <p className="text-xs text-zinc-500">Cód. {p.code}</p>
                        </div>
                        <span className="whitespace-nowrap text-[13px] font-semibold tabular-nums text-brand-700">{formatPrice(p.priceCents ?? 0)}</span>
                        <button className="btn-icon btn-ghost h-7 w-7" title="Trocar por outro parecido" aria-label="Trocar produto" onClick={() => swap(gi, pi)} disabled={!!busy}>{busy === `swap-${gi}-${pi}` ? <Spinner /> : <Dices className="h-3.5 w-3.5" />}</button>
                        <button className="btn-icon btn-ghost h-7 w-7" title="Remover" aria-label="Remover produto" onClick={() => remove(gi, pi)} disabled={!!busy}><X className="h-3.5 w-3.5" /></button>
                      </li>
                    ))}
                    {g.products.length === 0 && <li className="px-3 py-4 text-center text-xs text-zinc-500">Flyer vazio: ele será ignorado.</li>}
                  </ul>
                </div>
              ))}
            </div>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button className="btn-accent h-11 px-5 text-[15px]" onClick={generate} disabled={!!busy || !groups.some((g) => g.products.length)}>
                {busy === "generate" ? <Spinner /> : <Wand2 className="h-4 w-4" />}Aprovar e gerar {groups.filter((g) => g.products.length).length} prompts
              </button>
              <span className="text-xs text-zinc-500">{fmt.label} {fmt.width}×{fmt.height} · {styleLabel} · logo e fotos vão como imagens de referência</span>
            </div>
          </Section>
        </div>
      )}

      {result && (
        <div ref={resultRef} className="scroll-mt-20">
          <Section n={3} title="Lote salvo" subtitle="Para gerar as artes automaticamente, peça ao Claude: /gerar-flyers. Se preferir, faça manualmente em cada flyer."
            aside={<button className="btn-ghost btn-sm" onClick={restart}><RotateCcw className="h-3.5 w-3.5" />Novo lote</button>}>
            <ChatGptBatchView ctx={ctx} flyers={result} campaign={null} batchId={batchId} embedded />
          </Section>
        </div>
      )}
    </div>
  );
}
