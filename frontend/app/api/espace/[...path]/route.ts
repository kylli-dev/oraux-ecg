import { NextRequest, NextResponse } from "next/server";
import { estReveilRender, fetchRender } from "../../_render";

// Relais des espaces candidat, examinateur et surveillant vers l'API Render.
//
// Pourquoi : appelée directement depuis le navigateur, l'API Render est protégée par
// Cloudflare, qui impose parfois un test anti-robot à certaines adresses IP (réseaux
// d'entreprise ou d'établissement partagés) — un appel d'API ne peut pas le passer et
// reçoit 429 (« Cf-Mitigated: challenge »), d'où « Le serveur est momentanément
// indisponible ». Relayée par le serveur Vercel (comme l'admin), la requête ne vient plus
// de l'adresse du visiteur.
//
// Simple relais : seules les routes publiques des trois espaces sont permises, le jeton
// de l'utilisateur (Authorization) est transmis tel quel et AUCUNE clé admin n'est ajoutée.
// L'adresse IP réelle du visiteur est transmise (X-Client-IP, authentifiée par
// X-Espace-Proxy-Key) pour que la limitation des tentatives de connexion reste par
// personne et non commune à tous les utilisateurs.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BASE = process.env.API_BASE_URL ?? process.env.NEXT_PUBLIC_API_BASE_URL ?? "";
const CLE_RELAIS = process.env.ADMIN_API_KEY ?? "";
const ESPACES = new Set(["portal", "examinateur", "surveillant"]);
// Sous la limite Vercel (maxDuration) : une réponse contrôlée plutôt qu'un délai dépassé brut
const DELAI_MS = 55_000;

function ipVisiteur(req: NextRequest): string {
  return req.headers.get("x-real-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
}

function estBinaire(ct: string): boolean {
  return ct.includes("application/pdf") || ct.includes("application/zip") ||
    ct.includes("application/vnd.openxmlformats") || ct.includes("application/octet-stream");
}

async function relayer(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  if (!path.length || !ESPACES.has(path[0])) {
    return NextResponse.json({ detail: "Route inconnue" }, { status: 404 });
  }
  if (!BASE) return NextResponse.json({ detail: "API_BASE_URL manquant" }, { status: 500 });

  // Chemin rendu tel que demandé (avec ou sans « / » final : FastAPI y est sensible)
  const brut = req.nextUrl.pathname.replace(/^\/api\/espace/, "");
  const url = `${BASE}${brut}${req.nextUrl.search}`;

  const entetes: Record<string, string> = {};
  const auth = req.headers.get("authorization");
  if (auth) entetes["Authorization"] = auth;
  const ip = ipVisiteur(req);
  if (ip && CLE_RELAIS) {
    entetes["X-Client-IP"] = ip;
    entetes["X-Espace-Proxy-Key"] = CLE_RELAIS;
  }

  let corps: ArrayBuffer | string | undefined;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const ct = req.headers.get("content-type") ?? "";
    if (ct) entetes["Content-Type"] = ct;
    corps = ct.includes("multipart") ? await req.arrayBuffer() : await req.text();
    if (corps === "") corps = undefined;
  }

  try {
    // Réveil raté de Render ou coupure sur une lecture : renvoyé jusqu'à DELAI_MS (_render.ts)
    const r = await fetchRender(
      url,
      { method: req.method, headers: entetes, body: corps, cache: "no-store" },
      { budgetMs: DELAI_MS, essaiMs: DELAI_MS },
    );
    if (r.status === 204) return new NextResponse(null, { status: 204 });
    if (estReveilRender(r)) {
      return NextResponse.json(
        { detail: "Le serveur redémarre, veuillez réessayer dans quelques instants.", code: "backend_waking_up" },
        { status: 503 },
      );
    }
    const ct = r.headers.get("content-type") ?? "application/json";
    const contenu = estBinaire(ct) ? await r.arrayBuffer() : await r.text();
    const sortie: Record<string, string> = { "Content-Type": ct, "Cache-Control": "no-store" };
    const cd = r.headers.get("content-disposition");
    if (cd) sortie["Content-Disposition"] = cd;
    return new NextResponse(contenu, { status: r.status, headers: sortie });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      return NextResponse.json(
        { detail: "Le serveur redémarre, veuillez réessayer dans quelques instants.", code: "backend_waking_up" },
        { status: 503 },
      );
    }
    return NextResponse.json({ detail: "Serveur injoignable, réessayez dans quelques instants." }, { status: 502 });
  }
}

export const GET = relayer;
export const POST = relayer;
export const PUT = relayer;
export const PATCH = relayer;
export const DELETE = relayer;
