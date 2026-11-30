/**
 * Monta o "lote do dia": escolhe produtos de uma categoria e os distribui entre
 * os flyers, juntando no mesmo flyer o que tem a ver entre si (mesmo tipo de
 * produto, mesma marca, palavras em comum) e reservando os mais relevantes e
 * de maior valor para os flyers de 1 produto (destaques).
 *
 * "Relevância" = posição na listagem da categoria no site (rank 0 = primeiro).
 * Função pura: não acessa rede nem banco.
 */

export interface Candidate {
  code: string;
  name: string;
  cardPriceCents: number;
  rank: number;
  brand?: string;
  stock?: number;
  isNew?: boolean;
}

export interface PlannedFlyer<T extends Candidate = Candidate> {
  size: number;
  theme: string;
  products: T[];
}

const STOP = new Set([
  "de", "da", "do", "das", "dos", "com", "sem", "para", "por", "pra", "em", "e", "ou", "a", "o", "as", "os", "um", "uma",
  "c", "s", "p", "x", "kit", "und", "un", "unid", "unidade", "unidades", "pct", "pacote", "cx", "caixa", "pc", "pcs", "peca", "pecas",
  "preto", "preta", "branco", "branca", "azul", "vermelho", "vermelha", "verde", "amarelo", "amarela", "rosa", "roxo", "roxa", "cinza",
  "prata", "dourado", "dourada", "laranja", "marrom", "bege", "transparente", "colorido", "colorida", "sortido", "sortida", "cores",
  "novo", "nova", "original", "linha", "modelo", "tipo", "serie", "pro", "plus", "max", "mini", "rgb", "led", "usb",
]);

function norm(s: string) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Palavras significativas do nome (sem números, medidas, cores e conectivos). */
export function nameTokens(name: string): string[] {
  return norm(name)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOP.has(t) && !/\d/.test(t))
    .map((t) => (t.length > 4 && t.endsWith("s") ? t.slice(0, -1) : t)); // "roupas" ≈ "roupa"
}

/** Tipo do produto = primeira palavra significativa (ex.: "mouse", "teclado", "squeeze"). */
export function productType(name: string): string {
  return nameTokens(name)[0] ?? "";
}

export function similarity(a: string, b: string): number {
  const ta = new Set(nameTokens(a));
  const tb = new Set(nameTokens(b));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  ta.forEach((t) => tb.has(t) && inter++);
  const jaccard = inter / (ta.size + tb.size - inter);
  const sameType = productType(a) && productType(a) === productType(b) ? 1 : 0;
  return sameType + jaccard;
}

const title = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** Tema do flyer: o tipo de produto mais frequente no grupo. */
export function groupTheme(products: { name: string }[]): string {
  const count = new Map<string, number>();
  for (const p of products) {
    const t = productType(p.name);
    if (t) count.set(t, (count.get(t) ?? 0) + 1);
  }
  const best = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!best) return "";
  if (!(best[1] >= Math.ceil(products.length / 2) || products.length === 1)) return "Variados";
  // Mostra a palavra como está escrita no nome (com acento), ex.: "Água" em vez de "agua".
  for (const p of products) {
    const word = p.name.split(/[^\p{L}\p{N}]+/u).find((w) => norm(w) === best[0]);
    if (word) return title(word.toLowerCase());
  }
  return title(best[0]);
}

/**
 * Distribui os candidatos nos tamanhos pedidos (ex.: [6,6,6,1,1,1]).
 * Os flyers voltam na mesma ordem dos tamanhos. Se faltar produto, o flyer fica menor.
 */
export function planBatch<T extends Candidate>(candidates: T[], sizes: number[], opts: { maxPerType?: (size: number) => number } = {}): { flyers: PlannedFlyer<T>[]; spare: T[] } {
  // Padrão: no máximo 2/3 do flyer com o mesmo tipo de produto (6 → 4), para não ficar repetitivo.
  const maxPerType = opts.maxPerType ?? ((size: number) => Math.max(2, Math.ceil((size * 2) / 3)));
  const pool = [...candidates].sort((a, b) => a.rank - b.rank);
  const used = new Set<string>();
  const take = (p: T) => { used.add(p.code); return p; };
  const free = () => pool.filter((p) => !used.has(p.code));
  const out: PlannedFlyer<T>[] = sizes.map((size) => ({ size, theme: "", products: [] }));

  // 1) Destaques (flyers de 1 produto): maior valor, com peso para a relevância, de tipos diferentes.
  const singles = out.filter((f) => f.size === 1);
  if (singles.length) {
    const len = Math.max(1, pool.length);
    const heroScore = (p: T) => p.cardPriceCents * (1 - (0.5 * p.rank) / len);
    const byValue = [...pool].sort((a, b) => heroScore(b) - heroScore(a) || a.rank - b.rank);
    const types = new Set<string>();
    for (const f of singles) {
      const pick = byValue.find((p) => !used.has(p.code) && !types.has(productType(p.name))) ?? byValue.find((p) => !used.has(p.code)) ?? free()[0];
      if (!pick) break;
      types.add(productType(pick.name));
      f.products.push(take(pick));
    }
  }

  // 2) Flyers com vários produtos: semente = mais relevante livre; completa com os mais parecidos com o grupo,
  //    respeitando o limite por tipo e evitando os tipos já usados nos destaques e nos outros flyers.
  const singleTypes = new Set(singles.flatMap((f) => f.products.map((p) => productType(p.name))));
  const multiTypes = new Map<string, number>();
  const multis = out.filter((f) => f.size > 1).sort((a, b) => b.size - a.size);
  for (const f of multis) {
    const remaining = free();
    if (!remaining.length) break;
    const cap = maxPerType(f.size);
    const fresh = (p: T) => !singleTypes.has(productType(p.name)) && !multiTypes.has(productType(p.name));
    const seed = remaining.find(fresh) ?? remaining[0];
    f.products.push(take(seed));
    while (f.products.length < f.size) {
      const count = new Map<string, number>();
      f.products.forEach((q) => count.set(productType(q.name), (count.get(productType(q.name)) ?? 0) + 1));
      const all = free();
      if (!all.length) break;
      const rest = all.filter((p) => (count.get(productType(p.name)) ?? 0) < cap);
      const options = rest.length ? rest : all;
      let best = options[0];
      let bestScore = -Infinity;
      for (const p of options) {
        const avg = f.products.reduce((s, q) => s + similarity(p.name, q.name), 0) / f.products.length;
        const t = productType(p.name);
        const penalty = (singleTypes.has(t) ? 0.4 : 0) + (multiTypes.has(t) ? 0.3 : 0);
        const score = avg - penalty - p.rank * 0.002; // empate: o mais relevante
        if (score > bestScore) { bestScore = score; best = p; }
      }
      f.products.push(take(best));
    }
    f.products.forEach((q) => multiTypes.set(productType(q.name), (multiTypes.get(productType(q.name)) ?? 0) + 1));
    // Dentro do flyer, mantém a ordem de relevância.
    f.products.sort((a, b) => a.rank - b.rank);
  }

  out.forEach((f) => (f.theme = groupTheme(f.products)));
  return { flyers: out, spare: free() };
}

/** Plano padrão do dia: 3 flyers com 6 produtos e 3 flyers com 1 produto. */
export const DEFAULT_DAILY_PLAN = [6, 6, 6, 1, 1, 1];

function jaccard(a: string, b: string) {
  const ta = new Set(nameTokens(a));
  const tb = new Set(nameTokens(b));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  ta.forEach((t) => tb.has(t) && inter++);
  return inter / (ta.size + tb.size - inter);
}

/**
 * Variações do mesmo produto (outra cor, aroma, tamanho): mesmo tipo, mesma marca
 * e nomes muito parecidos. Ex.: "Água Perfumada Lavanda 500ml Via Aroma" e
 * "Água Perfumada Breeze 500ml Via Aroma".
 */
export function isVariant(a: Candidate, b: Candidate): boolean {
  if (productType(a.name) !== productType(b.name) || !productType(a.name)) return false;
  // Marcas diferentes só contam como repetição se o nome for praticamente o mesmo.
  if (a.brand && b.brand && a.brand !== b.brand) return jaccard(a.name, b.name) >= 0.8 && modelTokens(a.name).join() === modelTokens(b.name).join();
  // Modelos diferentes (M711 x G305, 500ml x 1l) não são variações.
  const ma = modelTokens(a.name);
  const mb = modelTokens(b.name);
  if (ma.length || mb.length) {
    if (ma.length !== mb.length || ma.some((t) => !mb.includes(t))) return false;
    return jaccard(a.name, b.name) >= 0.4;
  }
  return jaccard(a.name, b.name) >= 0.6;
}

/** Códigos de modelo e medidas no nome (ex.: "m711", "g305", "500ml"). */
export function modelTokens(name: string): string[] {
  // Medidas (500ml, 16l, 40cm, 1kg, 220v) indicam tamanho/versão do mesmo produto, não outro modelo.
  const measure = /^\d+([.,]\d+)?(ml|l|lt|lts|cm|mm|m|kg|g|un|und|pcs|pc|fls|w|v|gb|tb|mah)?$/;
  return [...new Set(norm(name).split(/[^a-z0-9]+/).filter((t) => /\d/.test(t) && t.length >= 2 && !measure.test(t)))].sort();
}

/** Mantém só o primeiro (o mais relevante) de cada família de variações. */
export function dedupeVariants<T extends Candidate>(list: T[]): { kept: T[]; removed: number } {
  const kept: T[] = [];
  for (const c of list) if (!kept.some((k) => isVariant(k, c))) kept.push(c);
  return { kept, removed: list.length - kept.length };
}

/**
 * Relevância própria (sem usar a ordem do site), usada quando a IA não está
 * configurada: estoque alto (produto que gira), lançamento e valor do item.
 */
export function heuristicScore(c: Candidate): number {
  const stock = Math.log10(1 + Math.max(0, c.stock ?? 0));
  const price = Math.log10(1 + Math.max(0, c.cardPriceCents) / 100);
  return stock * 1.2 + price * 0.8 + (c.isNew ? 0.8 : 0);
}

/** Reordena pela relevância própria e renumera o rank (0 = mais relevante). */
export function rankByHeuristic<T extends Candidate>(list: T[]): T[] {
  return [...list]
    .map((c, i) => ({ c, s: heuristicScore(c) - i * 0.001 }))
    .sort((a, b) => b.s - a.s)
    .map(({ c }, rank) => ({ ...c, rank }));
}

/** Nome da marca para exibir ("redragon" → "Redragon"). */
export function brandLabel(brand: string) {
  return brand.split(/\s+/).map((w) => (w.length <= 3 && w === w.toUpperCase() ? w : title(w))).join(" ");
}

