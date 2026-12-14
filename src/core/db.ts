import { PrismaClient } from "@prisma/client";

// Prisma Postgres fornece só DATABASE_URL; Neon fornece também a conexão direta.
process.env.DATABASE_URL_UNPOOLED ||= process.env.DATABASE_URL;

/**
 * Na Vercel cada função roda em uma instância separada e o banco gratuito aceita
 * poucas conexões simultâneas ("too many connections"). Cada instância usa então
 * uma única conexão, esperando a vez em vez de abrir outras.
 */
export function withConnectionLimit(url: string | undefined): string | undefined {
  if (!url || !/^postgres(ql)?:\/\//.test(url)) return url;
  try {
    const u = new URL(url);
    if (!u.searchParams.has("connection_limit")) u.searchParams.set("connection_limit", "1");
    if (!u.searchParams.has("pool_timeout")) u.searchParams.set("pool_timeout", "20");
    return u.toString();
  } catch {
    return url;
  }
}

/**
 * O app usa o pooler do Prisma Postgres (pooled.db.prisma.io): a conexão direta
 * (db.prisma.io) aceita poucas conexões por papel, e cada função da Vercel abre a
 * sua — com várias rotas aquecidas o banco recusa as novas ("too many connections
 * for role"). A conexão direta fica só para as migrações (DATABASE_URL_UNPOOLED).
 * O pooler trabalha em modo transação, então o Prisma não pode usar prepared
 * statements nomeados: `pgbouncer=true` desliga isso.
 */
export function toPooledUrl(url: string | undefined): string | undefined {
  if (!url || !/^postgres(ql)?:\/\//.test(url)) return url;
  try {
    const u = new URL(url);
    if (u.hostname === "db.prisma.io") u.hostname = "pooled.db.prisma.io";
    if (u.hostname === "pooled.db.prisma.io" && !u.searchParams.has("pgbouncer")) u.searchParams.set("pgbouncer", "true");
    return u.toString();
  } catch {
    return url;
  }
}

const g = globalThis as unknown as { prisma?: PrismaClient };
export const db = g.prisma ?? new PrismaClient({ log: ["error"], datasourceUrl: withConnectionLimit(toPooledUrl(process.env.DATABASE_URL)) });
g.prisma = db;
