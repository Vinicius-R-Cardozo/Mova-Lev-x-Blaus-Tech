import { isIP } from "node:net";
import type { FastifyRequest } from "fastify";
import { env } from "../env";

/**
 * IP real de quem fez a requisição — base dos limites de tentativas, do bloqueio de login
 * e da auditoria.
 *
 * Em produção a API fica no Render, atrás do Cloudflare. O Render só ACRESCENTA ao
 * X-Forwarded-For que o cliente mandou, então o primeiro valor desse cabeçalho pode ser
 * forjado (e burlaria todos os limites por IP). Já o CF-Connecting-IP é gravado pelo
 * Cloudflare, que recusa (403) requisições que tentam mandá-lo. Fora de produção não há
 * Cloudflare na frente: vale o IP da conexão.
 */
export function clientIp(req: FastifyRequest): string {
  if (env.NODE_ENV === "production") {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string" && isIP(cf.trim())) return cf.trim();
  }
  return req.ip;
}
