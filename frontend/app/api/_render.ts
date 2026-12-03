// Appel de l'API Render depuis les relais Vercel (/api/backend, /api/espace), en passant
// le cap des réveils ratés de Render (offre gratuite, mise en veille après 15 min) :
// - 503 renvoyé par Render lui-même (en-tête x-render-routing, ex. « hibernate-wake-error ») :
//   la requête n'a pas atteint l'API — on la renvoie, quelle que soit la méthode ;
// - connexion coupée (« fetch failed ») : renvoyée seulement pour une lecture (GET/HEAD),
//   car une écriture a pu être traitée avant la coupure.
// Au-delà du budget, on rend la dernière réponse (ou l'erreur) au relais, qui la traduit
// en message « Le serveur redémarre… ».

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PAUSE_MS = 3000;

export function estReveilRender(r: Response): boolean {
  return r.status === 503 && r.headers.has("x-render-routing");
}

export async function fetchRender(
  url: string,
  init: RequestInit,
  { budgetMs, essaiMs }: { budgetMs: number; essaiMs: number },
): Promise<Response> {
  const fin = Date.now() + budgetMs;
  const lecture = !init.method || init.method === "GET" || init.method === "HEAD";
  for (;;) {
    const reste = fin - Date.now();
    const controleur = new AbortController();
    const minuteur = setTimeout(() => controleur.abort(), Math.max(1000, Math.min(essaiMs, reste)));
    try {
      const r = await fetch(url, { ...init, signal: controleur.signal });
      if (estReveilRender(r) && fin - Date.now() > PAUSE_MS + 1000) {
        await r.body?.cancel();
        await sleep(PAUSE_MS);
        continue;
      }
      return r;
    } catch (e) {
      const coupure = !(e instanceof Error && e.name === "AbortError");
      if (coupure && lecture && fin - Date.now() > PAUSE_MS + 1000) {
        await sleep(PAUSE_MS);
        continue;
      }
      throw e;
    } finally {
      clearTimeout(minuteur);
    }
  }
}
