// Adresse de l'API pour les espaces candidat, examinateur et surveillant.
// En production : le relais du site (/api/espace, app/api/espace/[...path]/route.ts), pour
// que les requêtes ne partent pas de l'adresse IP du visiteur — Cloudflare, devant Render,
// imposait parfois un test anti-robot à des réseaux entiers (429, page « serveur
// momentanément indisponible »). En développement : l'API locale, comme avant.
export const API_ESPACE =
  process.env.NODE_ENV === "production"
    ? "/api/espace"
    : (process.env.NEXT_PUBLIC_API_URL ?? process.env.NEXT_PUBLIC_PORTAL_API_URL ?? "http://localhost:8000");
