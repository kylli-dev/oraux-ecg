import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { estReveilRender, fetchRender } from "../../_render";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const BASE = process.env.API_BASE_URL ?? process.env.NEXT_PUBLIC_API_BASE_URL ?? "";
const KEY  = process.env.ADMIN_API_KEY ?? "";

// Le backend Render (plan Free) se met en veille après 15 min d'inactivité et met
// 30-60s à redémarrer. On abandonne notre propre fetch avant la limite Vercel
// (maxDuration) pour renvoyer une réponse contrôlée plutôt qu'un
// FUNCTION_INVOCATION_TIMEOUT brut — le frontend peut alors afficher un message
// clair et réessayer automatiquement (voir `apiCall` dans admin/page.tsx).
// Les lectures abandonnent vite (8 s) pour afficher tôt le message de réveil. Les écritures
// ont plus de temps : certaines (générer une journée…) dépassent 8 s sur un serveur bien
// réveillé, et les couper les faisait passer pour un réveil puis renvoyer en boucle alors
// que le serveur continuait à les traiter.
const BACKEND_TIMEOUT_MS = 8000;
const BACKEND_TIMEOUT_ECRITURE_MS = 55000;

// Réveil raté de Render (503 « hibernate-wake-error ») ou connexion coupée sur une lecture :
// renvoyé dans le même délai (app/api/_render.ts) ; s'il persiste, réponse « le serveur
// redémarre » (503 backend_waking_up) que le client admin réessaie lui-même.
async function fetchBackend(url: string, init: RequestInit): Promise<Response> {
  if (!init.method || init.method === "GET") return fetchLecture(url, init);
  const r = await fetchRender(url, init, { budgetMs: BACKEND_TIMEOUT_ECRITURE_MS, essaiMs: BACKEND_TIMEOUT_ECRITURE_MS });
  if (estReveilRender(r)) throw Object.assign(new Error("Réveil de Render"), { name: "AbortError" });
  return r;
}

// Lecture : sans réponse en 8 s, on vérifie si le serveur est éveillé (/health). Endormi →
// « le serveur redémarre » (le client réessaie). Éveillé → la requête est juste longue : on
// continue de l'attendre. Avant, elle était coupée puis renvoyée par l'écran toutes les
// quelques secondes alors que le serveur la traitait toujours : les copies s'empilaient
// jusqu'à le bloquer (panne du 2026-12-09, 1 600 requêtes en cours).
const LECTURE_ATTENTE_MAX_MS = 50000;
const reveil = () => Object.assign(new Error("Réveil de Render"), { name: "AbortError" });
const pause = (ms: number) => new Promise<null>((r) => setTimeout(() => r(null), ms));

async function serveurEveille(): Promise<boolean> {
  try {
    const r = await fetch(`${BASE}/health`, { cache: "no-store", signal: AbortSignal.timeout(3000) });
    return r.ok && !estReveilRender(r);
  } catch {
    return false;
  }
}

async function fetchLecture(url: string, init: RequestInit): Promise<Response> {
  const controleur = new AbortController();
  const minuteur = setTimeout(() => controleur.abort(), LECTURE_ATTENTE_MAX_MS);
  const requete = fetch(url, { ...init, signal: controleur.signal });
  requete.catch(() => {}); // rejet traité plus bas : évite une erreur « non gérée »
  let eveille = false;
  try {
    let r = await Promise.race([requete, pause(BACKEND_TIMEOUT_MS)]);
    if (r === null) {
      if (!(await serveurEveille())) { controleur.abort(); throw reveil(); }
      eveille = true;
      r = await requete;
    }
    if (estReveilRender(r)) throw reveil();
    return r;
  } catch (e) {
    // Serveur éveillé mais réponse au-delà de 50 s : erreur affichée, jamais renvoyée
    // automatiquement (la renvoyer referait le même calcul en double)
    if (eveille) throw Object.assign(new Error("Réponse trop longue"), { name: "TropLong" });
    // Connexion coupée : traité comme un redémarrage
    if (e instanceof Error && e.name !== "AbortError") throw reveil();
    throw e;
  } finally {
    clearTimeout(minuteur);
  }
}

// Toute requête vers l'API admin doit venir d'un admin connecté (cookie de session valide).
// Sans ce contrôle, ce proxy — qui ajoute lui-même la clé ADMIN_API_KEY — exposait toute
// l'API d'administration (lecture ET modification) à n'importe qui sur Internet : le
// middleware ne protège que les PAGES /admin, pas les routes /api/*.
function nonAuthentifie() {
  return NextResponse.json({ detail: "Authentification administrateur requise" }, { status: 401 });
}

function wakingUpResponse() {
  return NextResponse.json(
    { detail: "Le serveur redémarre, veuillez réessayer dans quelques instants.", code: "backend_waking_up" },
    { status: 503 }
  );
}

type SessionAdmin = { role: string; id: string; username: string };

async function currentAdmin(req: NextRequest): Promise<SessionAdmin | null> {
  const token = req.cookies.get("admin_session")?.value;
  if (!token || !process.env.JWT_SECRET) return null;
  try {
    const secret = new TextEncoder().encode(process.env.JWT_SECRET);
    const { payload } = await jwtVerify(token, secret);
    if (typeof payload.role !== "string") return null;
    return {
      role: payload.role,
      id: typeof payload.sub === "string" ? payload.sub : "",
      username: typeof payload.username === "string" ? payload.username : "",
    };
  } catch {
    return null;
  }
}

// Identité de l'admin connecté, pour le journal d'activité (onglet Monitoring)
function enTetesAdmin(admin: SessionAdmin): Record<string, string> {
  return {
    "X-Admin-Api-Key": KEY,
    "X-Admin-Role": admin.role,
    "X-Admin-Id": admin.id,
    // encodeURIComponent : un en-tête HTTP n'accepte pas les caractères accentués
    "X-Admin-Username": encodeURIComponent(admin.username),
  };
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const joined   = path.join("/");
  const search   = req.nextUrl.searchParams.toString();
  const url      = `${BASE}/admin/${joined}/${search ? "?" + search : ""}`;

  if (!KEY)  return NextResponse.json({ detail: "ADMIN_API_KEY manquant" },  { status: 500 });
  if (!BASE) return NextResponse.json({ detail: "API_BASE_URL manquant" }, { status: 500 });

  const admin = await currentAdmin(req);
  if (!admin) return nonAuthentifie();

  try {
    const headers = enTetesAdmin(admin);
    const r = await fetchBackend(url, { headers, cache: "no-store" });
    const ct = r.headers.get("content-type") ?? "application/json";
    const isBinary = ct.includes("application/pdf") || ct.includes("application/zip") ||
      ct.includes("application/vnd.openxmlformats") || ct.includes("application/octet-stream");
    const body = isBinary ? await r.arrayBuffer() : await r.text();
    const resHeaders: Record<string, string> = { "Content-Type": ct, "Cache-Control": "no-store" };
    const cd = r.headers.get("content-disposition");
    if (cd) resHeaders["Content-Disposition"] = cd;
    return new NextResponse(body, { status: r.status, headers: resHeaders });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") return wakingUpResponse();
    if (e instanceof Error && e.name === "TropLong") {
      return NextResponse.json({ detail: "Le serveur a mis trop de temps à répondre. Réessayez dans un moment." }, { status: 504 });
    }
    return NextResponse.json({ detail: String(e) }, { status: 502 });
  }
}

async function mut(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const joined   = path.join("/");
  const search   = req.nextUrl.searchParams.toString();
  // Pas de trailing slash pour les mutations : le body multipart serait perdu sur le 307 redirect
  const url      = `${BASE}/admin/${joined}${search ? "?" + search : ""}`;

  if (!KEY)  return NextResponse.json({ detail: "ADMIN_API_KEY manquant" },  { status: 500 });
  if (!BASE) return NextResponse.json({ detail: "API_BASE_URL manquant" }, { status: 500 });

  const admin = await currentAdmin(req);
  if (!admin) return nonAuthentifie();

  try {
    const ct   = req.headers.get("content-type") ?? "";
    const body = ct.includes("multipart") ? await req.arrayBuffer() : await req.text();
    const hdrs = enTetesAdmin(admin);
    if (body) hdrs["Content-Type"] = ct.includes("multipart") ? ct : "application/json";

    const r = await fetchBackend(url, {
      method: req.method,
      headers: hdrs,
      body: body instanceof ArrayBuffer ? body : (body || undefined),
      cache: "no-store",
    });

    if (r.status === 204) return new NextResponse(null, { status: 204 });
    const resCt = r.headers.get("content-type") ?? "application/json";
    const isBinary = resCt.includes("application/pdf") || resCt.includes("application/zip") ||
      resCt.includes("application/vnd.openxmlformats") || resCt.includes("application/octet-stream");
    const resBody = isBinary ? await r.arrayBuffer() : await r.text();
    const resHeaders: Record<string, string> = { "Content-Type": resCt, "Cache-Control": "no-store" };
    const cd = r.headers.get("content-disposition");
    if (cd) resHeaders["Content-Disposition"] = cd;
    return new NextResponse(resBody, { status: r.status, headers: resHeaders });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") return wakingUpResponse();
    return NextResponse.json({ detail: String(e) }, { status: 502 });
  }
}

export const POST   = mut;
export const PUT    = mut;
export const PATCH  = mut;
export const DELETE = mut;
