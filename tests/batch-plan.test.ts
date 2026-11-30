import { describe, expect, it } from "vitest";
import { brandLabel, dedupeVariants, DEFAULT_DAILY_PLAN, groupTheme, heuristicScore, isVariant, nameTokens, planBatch, productType, rankByHeuristic, similarity, type Candidate } from "@/modules/flyer-studio/domain/batch-plan";

let n = 0;
const c = (name: string, price = 5000): Candidate => ({ code: String(1000 + n), name, cardPriceCents: price, rank: n++ });

describe("tokens e similaridade", () => {
  it("ignora cores, medidas e conectivos", () => {
    expect(nameTokens("Mouse Gamer Sem Fio Preto 7200 DPI RGB")).toEqual(["mouse", "gamer", "fio", "dpi"]);
    expect(nameTokens("Amaciante de Roupas")).toEqual(["amaciante", "roupa"]);
    expect(productType("Caneca Térmica Inox 450ml")).toBe("caneca");
  });
  it("mesmo tipo é mais parecido que tipos diferentes", () => {
    expect(similarity("Mouse Gamer Redragon", "Mouse Office Logitech")).toBeGreaterThan(similarity("Mouse Gamer Redragon", "Teclado Gamer Redragon"));
  });
  it("tema do grupo", () => {
    expect(groupTheme([{ name: "Mouse A" }, { name: "Mouse B" }, { name: "Teclado C" }])).toBe("Mouse");
    expect(groupTheme([{ name: "Mouse A" }, { name: "Teclado B" }, { name: "Fone C" }])).toBe("Variados");
  });
});

describe("planBatch", () => {
  n = 0;
  const cands = [
    ...["Mouse Gamer A", "Mouse Gamer B", "Mouse Office C", "Mouse Sem Fio D", "Mouse Vertical E", "Mouse Pad F", "Mouse Gamer G"].map((x) => c(x)),
    ...["Teclado Mecânico A", "Teclado Gamer B", "Teclado Office C", "Teclado Sem Fio D", "Teclado Compacto E", "Teclado Numérico F"].map((x) => c(x)),
    ...["Headset Gamer A", "Headset Office B", "Headset Bluetooth C", "Headset USB D", "Headset 7.1 E", "Headset Infantil F"].map((x) => c(x)),
    c("Cadeira Gamer Premium", 129900), c("Monitor Gamer 27", 99900), c("Notebook Gamer", 499900), c("Webcam Full HD", 19900),
  ];
  const { flyers, spare } = planBatch(cands, DEFAULT_DAILY_PLAN);

  it("respeita os tamanhos e a ordem do plano", () => {
    expect(flyers.map((f) => f.products.length)).toEqual([6, 6, 6, 1, 1, 1]);
  });
  it("não repete produto", () => {
    const codes = flyers.flatMap((f) => f.products.map((p) => p.code));
    expect(new Set(codes).size).toBe(codes.length);
    expect(spare.length).toBe(cands.length - codes.length);
  });
  it("destaques são os de maior valor e de tipos diferentes", () => {
    const singles = flyers.filter((f) => f.size === 1).map((f) => f.products[0].name);
    expect(singles).toEqual(expect.arrayContaining(["Notebook Gamer", "Cadeira Gamer Premium", "Monitor Gamer 27"]));
  });
  it("sem limite por tipo, agrupa por tipo de produto", () => {
    const r = planBatch(cands, DEFAULT_DAILY_PLAN, { maxPerType: (size) => size });
    const themes = r.flyers.filter((f) => f.size === 6).map((f) => f.theme).sort();
    expect(themes).toEqual(["Headset", "Mouse", "Teclado"]);
  });
  it("por padrão, no máximo 4 do mesmo tipo num flyer de 6", () => {
    for (const f of flyers.filter((x) => x.size === 6)) {
      const count = new Map<string, number>();
      f.products.forEach((p) => count.set(productType(p.name), (count.get(productType(p.name)) ?? 0) + 1));
      expect(Math.max(...count.values())).toBeLessThanOrEqual(4);
    }
  });
  it("com poucos produtos, os flyers ficam menores", () => {
    const r = planBatch(cands.slice(0, 4), [6, 1]);
    expect(r.flyers.map((f) => f.products.length)).toEqual([3, 1]);
  });
});

describe("variações, relevância própria e marcas", () => {
  const v = (name: string, brand = "via aroma", extra: Partial<Candidate> = {}): Candidate => ({ code: name, name, cardPriceCents: 3500, rank: 0, brand, ...extra });
  it("reconhece variações do mesmo produto (aroma/cor)", () => {
    expect(isVariant(v("Água Perfumada Lavanda Spray 500ml - Via Aroma"), v("Água Perfumada Breeze Spray 500ml - Via Aroma"))).toBe(true);
    expect(isVariant(v("Mouse Gamer Cobra M711 Preto", "redragon"), v("Mouse Gamer Cobra M711 Branco", "redragon"))).toBe(true);
    expect(isVariant(v("Mouse Gamer Cobra M711", "redragon"), v("Mouse Gamer Viper M711", "fortrek"))).toBe(false);
    expect(isVariant(v("Balde Mop Rotatorio 16l Cesto Inox", "flash limp"), v("Balde Mop Rotatorio 16l Cesto Inox", "noviça"))).toBe(true);
    expect(isVariant(v("Mouse Gamer Cobra"), v("Teclado Gamer Cobra"))).toBe(false);
    expect(isVariant(v("Mouse Gamer Redragon Cobra Pro M711 Rgb", "redragon"), v("Mouse Gamer Redragon King Lite M916 Rgb", "redragon"))).toBe(false);
    expect(isVariant(v("Mouse Usb M90 Preto Logitech", "logitech"), v("Mouse Usb M110 Silent Preto Logitech", "logitech"))).toBe(false);
    expect(isVariant(v("Base Mop Pó Articulada 40cm Euro", "euro"), v("Base Mop Pó Articulada 60cm Euro", "euro"))).toBe(true);
  });
  it("mantém só um de cada família", () => {
    const list = [v("Água Perfumada Lavanda Spray 500ml"), v("Água Perfumada Breeze Spray 500ml"), v("Álcool Gel 70 500ml", "clean")];
    const d = dedupeVariants(list);
    expect(d.kept.map((x) => x.name)).toEqual(["Água Perfumada Lavanda Spray 500ml", "Álcool Gel 70 500ml"]);
    expect(d.removed).toBe(1);
  });
  it("relevância própria favorece estoque e lançamentos, não a ordem do site", () => {
    const a = v("Produto A", "x", { stock: 3, rank: 0 });
    const b = v("Produto B", "x", { stock: 200, rank: 1 });
    const c = v("Produto C", "x", { stock: 3, rank: 2, isNew: true });
    expect(heuristicScore(b)).toBeGreaterThan(heuristicScore(a));
    expect(heuristicScore(c)).toBeGreaterThan(heuristicScore(a));
    expect(rankByHeuristic([a, b, c]).map((x) => x.name)[0]).toBe("Produto B");
    expect(rankByHeuristic([a, b, c]).map((x) => x.rank)).toEqual([0, 1, 2]);
  });
  it("nome da marca para exibir", () => {
    expect(brandLabel("redragon")).toBe("Redragon");
    expect(brandLabel("via aroma")).toBe("Via Aroma");
  });
});
