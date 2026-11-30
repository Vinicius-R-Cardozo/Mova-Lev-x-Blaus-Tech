"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import type { ProfileDTO } from "@movalev/shared";
import { API_URL } from "./site";
import { ApiError } from "./api";

/**
 * Sessão do Supabase Auth (link mágico e Google). O SDK é carregado sob demanda
 * para não pesar nas páginas da vitrine. A API valida o JWT em toda chamada.
 */
interface AuthState {
  ready: boolean;
  session: Session | null;
  profile: ProfileDTO | null;
  signInWithEmail: (email: string, next?: string) => Promise<void>;
  signInWithGoogle: (next?: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** fetch para a API com o token da sessão. */
  apiFetch: <T>(path: string, init?: RequestInit & { idempotencyKey?: string }) => Promise<T>;
  refreshProfile: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);
let clientPromise: Promise<SupabaseClient | null> | null = null;
const loadListeners = new Set<(c: SupabaseClient | null) => void>();

/**
 * Carrega o SDK do Supabase (~190 KB) só quando precisa: sessão existente ou ação de login.
 * Quem só navega na vitrine nunca baixa o SDK.
 */
export const getSupabase = () =>
  (clientPromise ??= import("./supabase").then((m) => {
    const client = m.supabaseBrowser();
    loadListeners.forEach((l) => l(client));
    return client;
  }));

/** Há sessão salva? (cookie sb-<projeto>-auth-token do @supabase/ssr) */
const hasSessionCookie = () => typeof document !== "undefined" && /(?:^|; )sb-[^=]+-auth-token(?:\.0)?=/.test(document.cookie);

/**
 * Destino depois do login: só caminhos desta loja. Resolve como o navegador faria — assim
 * "/\site.com", "/\t/site.com" e afins (que o navegador leria como outro site) caem no padrão.
 */
const safeNext = (next?: string | null) => {
  if (!next || !next.startsWith("/")) return "/conta";
  try {
    const base = "https://loja.invalid";
    const u = new URL(next, base);
    const path = `${u.pathname}${u.search}${u.hash}`;
    // "/..//site.com" vira "//site.com", que o navegador também leria como outro site.
    if (u.origin === base && !path.startsWith("//")) return path;
  } catch {
    /* inválido */
  }
  return "/conta";
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<ProfileDTO | null>(null);

  useEffect(() => {
    let unsub: (() => void) | undefined;
    const attach = (supabase: SupabaseClient | null) => {
      if (!supabase || unsub) return setReady(true);
      const { data } = supabase.auth.onAuthStateChange((_event, s) => {
        setSession(s);
        setReady(true);
      });
      unsub = () => data.subscription.unsubscribe();
    };
    loadListeners.add(attach);
    if (clientPromise) void clientPromise.then(attach);
    else if (hasSessionCookie()) void getSupabase();
    else setReady(true); // visitante sem sessão: nada a carregar
    return () => {
      loadListeners.delete(attach);
      unsub?.();
    };
  }, []);

  const apiFetch = useCallback(
    async <T,>(path: string, init: RequestInit & { idempotencyKey?: string } = {}): Promise<T> => {
      const { idempotencyKey: givenKey, ...rest } = init;
      const isAdmin = path.startsWith("/admin");
      const mutating = !!rest.method && rest.method.toUpperCase() !== "GET";
      // Painel: toda escrita leva um identificador único (a API recusa repetição).
      const idempotencyKey = givenKey ?? (isAdmin && mutating ? crypto.randomUUID() : undefined);
      const res = await fetch(`${API_URL}${path}`, {
        ...rest,
        headers: {
          ...(rest.body ? { "Content-Type": "application/json" } : {}),
          ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}),
          ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
          ...rest.headers,
        },
      });
      if (res.status === 204) return undefined as T;
      const ct = res.headers.get("content-type") ?? "";
      const data = ct.includes("json") ? await res.json() : await res.text();
      if (!res.ok) {
        const d = data as { error?: string; message?: string };
        // Sessão do painel inválida/expirada ou sem 2º fator: volta ao login do painel.
        if (isAdmin && res.status === 401 && typeof window !== "undefined" && !window.location.pathname.startsWith("/admin/login")) {
          const motivo = d?.error === "mfa_obrigatorio" ? "mfa" : d?.error === "sessao_expirada" ? "expirada" : "";
          window.location.assign(`/admin/login?next=${encodeURIComponent(window.location.pathname)}${motivo ? `&motivo=${motivo}` : ""}`);
        }
        throw new ApiError(res.status, d?.error ?? "erro", d?.message ?? "Não foi possível concluir.");
      }
      return data as T;
    },
    [session],
  );

  const refreshProfile = useCallback(async () => {
    if (!session) return setProfile(null);
    try {
      setProfile(await apiFetch<ProfileDTO>("/me"));
    } catch {
      setProfile(null);
    }
  }, [session, apiFetch]);

  useEffect(() => {
    void refreshProfile();
  }, [refreshProfile]);

  const value = useMemo<AuthState>(
    () => ({
      ready,
      session,
      profile,
      apiFetch,
      refreshProfile,
      async signInWithEmail(email, next) {
        const supabase = await getSupabase();
        if (!supabase) throw new Error("Login indisponível.");
        const { error } = await supabase.auth.signInWithOtp({
          email,
          options: { emailRedirectTo: `${window.location.origin}/auth/confirm?next=${encodeURIComponent(safeNext(next))}`, shouldCreateUser: true },
        });
        if (error) throw new Error(error.status === 429 ? "Muitas tentativas. Aguarde um minuto e tente de novo." : "Não foi possível enviar o link agora.");
      },
      async signInWithGoogle(next) {
        const supabase = await getSupabase();
        if (!supabase) throw new Error("Login indisponível.");
        const { error } = await supabase.auth.signInWithOAuth({
          provider: "google",
          options: { redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(safeNext(next))}` },
        });
        if (error) throw new Error("Login com Google indisponível no momento.");
      },
      async signOut() {
        const supabase = await getSupabase();
        await supabase?.auth.signOut();
        setProfile(null);
      },
    }),
    [ready, session, profile, apiFetch, refreshProfile],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useAuth fora do AuthProvider");
  return ctx;
}

export { safeNext };
