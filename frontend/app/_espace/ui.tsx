"use client";

// Éléments visuels partagés par les espaces candidat et examinateur (en-tête, cartes,
// titres, alertes) : une seule source pour garder la charte cohérente — rouge ENSAE
// #C62828, fond gris clair, texte foncé (pas de gris clair, voir lisibilité).

import "./espace.css";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft, GraduationCap, IdCard, Loader2, LogOut, User, CheckCircle2, AlertTriangle, AlertCircle, Info } from "lucide-react";

export const RED = "#C62828";

// Hauteur disponible entre l'en-tête rouge (64px) et le pied de page (~64px), pour
// centrer les cartes sans faire défiler la page
export const PAGE_MIN_H = "min-h-[calc(100vh-128px)]";

export const inputClass =
  "w-full px-4 py-2.5 rounded-lg border border-gray-300 bg-white text-sm text-gray-900 placeholder:text-gray-500 focus:outline-none focus:ring-2 focus:border-transparent transition";
export const inputStyle = { "--tw-ring-color": RED } as React.CSSProperties;

export const primaryButtonClass =
  "w-full py-2.5 rounded-lg text-white text-sm font-semibold shadow-sm transition hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-2";

// Pastille ronde aux initiales de la personne connectée ; un clic ouvre un menu avec son
// nom et « Se déconnecter ». Le nom vient de meUrl (…/me) ; tant qu'il n'est pas chargé, la
// pastille montre une icône.
// ── Lecture partagée de …/me ──
// Chaque page d'un espace lisait …/me deux ou trois fois (menu du profil, contrôle du mot de
// passe provisoire, page elle-même) : avec plusieurs personnes derrière la même adresse IP,
// Render finissait par répondre 429 (Too Many Requests). Une seule requête est désormais
// partagée et gardée 30 s ; un échec n'est pas gardé, et oublierMe() la jette (après un
// changement de mot de passe, pour ne pas renvoyer vers la page de changement).
export type ReponseMe = { status: number; data: any | null }; // status 0 = serveur injoignable
const DUREE_CACHE_ME_MS = 30_000;
const cacheMe = new Map<string, { t: number; p: Promise<ReponseMe> }>();

export function lireMe(meUrl: string, token: string): Promise<ReponseMe> {
  const cle = `${meUrl}|${token}`;
  const enCache = cacheMe.get(cle);
  if (enCache && Date.now() - enCache.t < DUREE_CACHE_ME_MS) return enCache.p;
  const p: Promise<ReponseMe> = fetch(meUrl, { headers: { Authorization: `Bearer ${token}` } })
    .then(async (r) => ({ status: r.status, data: r.ok ? await r.json() : null }))
    .catch(() => ({ status: 0, data: null }));
  cacheMe.set(cle, { t: Date.now(), p });
  p.then((r) => { if (!r.data) cacheMe.delete(cle); });
  return p;
}

export function oublierMe() {
  cacheMe.clear();
}

// Journée affichée par défaut dans les plannings (examinateur, surveillant) : aujourd'hui
// s'il y a des créneaux, sinon la prochaine, sinon la dernière passée. "" si aucune date.
export function journeeLaPlusProche(dates: string[]): string {
  const triees = [...new Set(dates)].sort();
  const aujourdhui = new Date().toLocaleDateString("sv-SE"); // AAAA-MM-JJ, heure locale
  return triees.find((d) => d >= aujourdhui) ?? triees[triees.length - 1] ?? "";
}

export type LienProfil ={ href: string; label: string; icon?: React.ReactNode };

function MenuProfil({ tokenKey, base, meUrl, liens = [] }: { tokenKey: string; base: string; meUrl: string; liens?: LienProfil[] }) {
  const router = useRouter();
  const [ouvert, setOuvert] = useState(false);
  const [moi, setMoi] = useState<{ prenom?: string; nom?: string } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const token = sessionStorage.getItem(tokenKey);
    if (!token) return;
    lireMe(meUrl, token).then(({ data: d }) => d && setMoi({ prenom: d.prenom, nom: d.nom }));
  }, [meUrl, tokenKey]);

  useEffect(() => {
    if (!ouvert) return;
    const clic = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOuvert(false); };
    const touche = (e: KeyboardEvent) => { if (e.key === "Escape") setOuvert(false); };
    document.addEventListener("mousedown", clic);
    document.addEventListener("keydown", touche);
    return () => { document.removeEventListener("mousedown", clic); document.removeEventListener("keydown", touche); };
  }, [ouvert]);

  const initiales = `${moi?.prenom?.trim()[0] ?? ""}${moi?.nom?.trim()[0] ?? ""}`.toUpperCase();
  const nomComplet = [moi?.prenom, moi?.nom].filter(Boolean).join(" ");

  return (
    <div ref={ref} className="relative shrink-0 lg:justify-self-end">
      <button
        type="button"
        onClick={() => setOuvert((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={ouvert}
        title={nomComplet || "Mon profil"}
        className="h-10 w-10 rounded-full bg-white flex items-center justify-center text-sm font-bold shadow-sm ring-2 ring-white/40 hover:ring-white transition"
        style={{ color: RED }}
      >
        {initiales || <User className="h-5 w-5" />}
      </button>
      {ouvert && (
        <div role="menu" className="absolute right-0 mt-2 w-60 rounded-xl bg-white shadow-lg border border-black/10 py-1 z-50">
          {nomComplet && (
            <div className="px-4 py-2.5 border-b border-black/5">
              <p className="text-sm font-semibold text-gray-900 truncate">{nomComplet}</p>
            </div>
          )}
          {liens.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              role="menuitem"
              onClick={() => setOuvert(false)}
              className="w-full flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-gray-900 hover:bg-red-50 transition"
            >
              <span className="h-4 w-4 shrink-0 [&>svg]:h-4 [&>svg]:w-4" style={{ color: RED }}>
                {l.icon ?? <IdCard />}
              </span>
              {l.label}
            </Link>
          ))}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              sessionStorage.removeItem(tokenKey);
              router.push(base);
            }}
            className="w-full flex items-center gap-2 px-4 py-2.5 text-sm font-medium text-gray-900 hover:bg-red-50 transition"
          >
            <LogOut className="h-4 w-4" style={{ color: RED }} />
            Se déconnecter
          </button>
        </div>
      )}
    </div>
  );
}

// En-tête rouge d'un espace. Le menu profil (initiales, déconnexion) n'apparaît pas sur les
// pages publiques (connexion, mot de passe oublié…).
// Compte dont le mot de passe a été généré par l'admin (envoyé par email) : vrai tant que
// l'utilisateur ne l'a pas remplacé par le sien. Lu sur …/me.
// `cle` (ex. la page en cours) relance la vérification ; la réponse ne vaut que pour la clé
// qui l'a demandée, pour ne pas renvoyer vers le changement juste après l'avoir fait.
export function useMotDePasseProvisoire(tokenKey: string, meUrl: string, cle = "") {
  const [etat, setEtat] = useState<{ cle: string; provisoire: boolean }>({ cle: "", provisoire: false });
  useEffect(() => {
    const token = sessionStorage.getItem(tokenKey);
    if (!token || !meUrl) return;
    let annule = false;
    lireMe(meUrl, token).then(({ data: d }) => {
      if (!annule && d) setEtat({ cle, provisoire: !!d.mot_de_passe_provisoire });
    });
    return () => { annule = true; };
  }, [tokenKey, meUrl, cle]);
  return etat.cle === cle && etat.provisoire;
}

export function EspaceHeader({
  libelle,
  base,
  tokenKey,
  meUrl,
  pagesPubliques,
  logoEnsae = false,
  onglets = [],
  liensProfil = [],
}: {
  libelle: string;
  base: string;
  tokenKey: string;
  meUrl: string;
  pagesPubliques: string[];
  logoEnsae?: boolean;
  onglets?: { href: string; label: string }[];
  // Entrées ajoutées au menu du profil (pastille aux initiales), au-dessus de la déconnexion
  liensProfil?: LienProfil[];
}) {
  const pathname = usePathname().replace(/\/$/, "");
  const connecte = !pagesPubliques.includes(pathname);
  const router = useRouter();
  // Première connexion avec le mot de passe provisoire : changement obligatoire. Revérifié
  // à chaque page ; toute autre page renvoie vers le changement de mot de passe.
  const pageMotDePasse = `${base}/changer-mot-de-passe`;
  const provisoire = useMotDePasseProvisoire(tokenKey, connecte ? meUrl : "", pathname) && connecte;
  useEffect(() => {
    if (provisoire && pathname !== pageMotDePasse) router.replace(pageMotDePasse);
  }, [provisoire, pathname, pageMotDePasse, router]);

  return (
    <header className="sticky top-0 z-40 shadow-md" style={{ backgroundColor: RED }}>
      {/* Identité à gauche, onglets centrés, déconnexion à droite. Sur petit écran, les onglets
          passent sur une seconde ligne qui défile horizontalement. */}
      <div className="px-4 lg:px-6 py-2 lg:py-0 lg:h-16 flex flex-wrap lg:grid lg:grid-cols-[1fr_auto_1fr] items-center justify-between gap-x-4">
        <Link href={connecte ? `${base}/accueil` : base} className="flex flex-1 lg:flex-none items-center gap-4 min-w-0">
          {logoEnsae ? (
            // Logo rendu en blanc pour s'accorder au bandeau rouge, comme dans l'espace admin
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src="/logo-ensae.png"
              alt="ENSAE — IP Paris"
              className="h-12 w-auto shrink-0 select-none brightness-0 invert"
              draggable={false}
            />
          ) : (
            <div className="h-9 w-9 rounded-xl bg-white flex items-center justify-center shadow-sm shrink-0">
              <GraduationCap className="h-5 w-5" style={{ color: RED }} />
            </div>
          )}
          <div className={`leading-tight min-w-0 ${logoEnsae ? "border-l border-white/40 pl-4" : ""}`}>
            <p className="text-sm font-bold text-white">Oraux ECG</p>
            <p className="text-xs text-white/90 truncate">{logoEnsae ? libelle : `ENSAE — IP Paris · ${libelle}`}</p>
          </div>
        </Link>
        {connecte && !provisoire && onglets.length > 0 && (
          <nav aria-label={libelle} className="order-3 lg:order-none w-full lg:w-auto min-w-0 mt-2 lg:mt-0 flex flex-wrap lg:flex-nowrap items-center gap-1 lg:overflow-x-auto">
            {onglets.map((o) => {
              const actif = pathname === o.href || pathname.startsWith(`${o.href}/`);
              return (
                <Link
                  key={o.href}
                  href={o.href}
                  aria-current={actif ? "page" : undefined}
                  className={`text-sm px-3 py-2 lg:py-1.5 rounded-lg whitespace-nowrap transition ${
                    actif ? "bg-white font-semibold" : "font-medium text-white hover:bg-white/15"
                  }`}
                  style={actif ? { color: RED } : undefined}
                >
                  {o.label}
                </Link>
              );
            })}
          </nav>
        )}
        {connecte && <MenuProfil tokenKey={tokenKey} base={base} meUrl={meUrl} liens={provisoire ? [] : liensProfil} />}
      </div>
    </header>
  );
}

export function EspaceFooter() {
  return (
    <footer className="py-6 text-center text-xs text-gray-700">
      Oraux ECG — ENSAE, Institut Polytechnique de Paris
    </footer>
  );
}

// Serveur injoignable ou momentanément saturé (429, 503 au réveil de Render…) : message et
// bouton pour réessayer, au lieu d'une page blanche
export function ServeurIndisponible() {
  return (
    <div className={`flex items-center justify-center ${PAGE_MIN_H} px-4`}>
      <div className="max-w-sm w-full bg-white rounded-xl border border-black/10 p-6 text-center">
        <AlertTriangle className="h-8 w-8 mx-auto mb-3 text-amber-600" />
        <p className="text-base font-semibold text-gray-900">Le serveur est momentanément indisponible</p>
        <p className="text-sm text-gray-700 mt-1.5">Patientez quelques instants puis réessayez.</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-5 px-4 py-2 rounded-lg text-white text-sm font-semibold hover:opacity-90 transition"
          style={{ backgroundColor: RED }}
        >
          Réessayer
        </button>
      </div>
    </div>
  );
}

export function PageLoader() {
  return (
    <div className={`flex items-center justify-center ${PAGE_MIN_H}`}>
      <Loader2 className="h-6 w-6 animate-spin" style={{ color: RED }} />
    </div>
  );
}

// Haut de l'accueil d'un espace : date du jour, « Bonjour Prénom », une ligne de détail.
// Pas d'avatar ni de carte : le contenu de la page vient juste en dessous.
export function AccueilTitre({ prenom, detail }: { prenom: string; detail?: React.ReactNode }) {
  const aujourdhui = new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  return (
    <header className="mb-2">
      <p className="text-sm font-medium text-gray-800 first-letter:uppercase">{aujourdhui}</p>
      <h1 className="titre-espace mt-1 text-3xl sm:text-4xl font-bold text-gray-900">Bonjour {prenom}</h1>
      {detail && <p className="mt-2 text-sm text-gray-800 break-words">{detail}</p>}
    </header>
  );
}

// Section d'une page d'espace : un filet et un titre, sans carte autour
export function Section({ titre, action, children, className = "" }: {
  titre: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={`mt-8 border-t border-black/10 pt-5 ${className}`}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="titre-espace text-lg font-bold text-gray-900">{titre}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

// Titre de page : lien retour vers l'accueil, titre, sous-titre et éventuelles actions à
// droite (exports…). `icon` est gardé pour compatibilité mais n'est plus affiché : un titre
// bien composé suffit, la pastille d'icône répétait le menu.
export function PageHeader({
  title,
  subtitle,
  retourHref,
  actions,
}: {
  icon?: React.ReactNode;
  title: string;
  subtitle?: React.ReactNode;
  retourHref: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-8">
      <Link
        href={retourHref}
        className="inline-flex items-center gap-1.5 text-sm font-medium text-gray-800 hover:text-black mb-4 transition"
      >
        <ArrowLeft className="h-4 w-4" />
        Accueil
      </Link>
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-0 flex-1 basis-48">
          <h1 className="titre-espace text-3xl font-bold text-gray-900">{title}</h1>
          {subtitle && <p className="text-sm text-gray-800 mt-1.5 max-w-prose">{subtitle}</p>}
        </div>
        {actions && <div className="w-full sm:w-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

// Carte centrée des pages de connexion / mot de passe
export function AuthCard({
  icon,
  title,
  subtitle,
  children,
  footer,
}: {
  icon?: React.ReactNode;
  title?: string;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className={`flex items-center justify-center ${PAGE_MIN_H} px-4 py-10`}>
      <div className="w-full max-w-sm">
        {/* `icon` n'est plus affiché (pastille d'icône retirée partout) */}
        <div className="relative overflow-hidden bg-white rounded-xl border border-black/10 p-8">
          {title && <h1 className="titre-espace text-2xl font-bold text-gray-900">{title}</h1>}
          {subtitle && <p className="text-sm text-gray-800 mt-1.5 mb-6">{subtitle}</p>}
          {children}
        </div>
        {footer && <div className="mt-5 text-center">{footer}</div>}
      </div>
    </div>
  );
}

// En-tête (titre + texte) à l'intérieur d'une AuthCard ; `icon` n'est plus affiché
export function AuthEntete({ title, children }: { icon?: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="titre-espace text-2xl font-bold text-gray-900">{title}</h1>
      <p className="text-sm text-gray-800 mt-1.5">{children}</p>
    </div>
  );
}

const TONS = {
  error: { cls: "bg-red-50 border-red-200 text-red-800", Icon: AlertCircle },
  success: { cls: "bg-green-50 border-green-200 text-green-800", Icon: CheckCircle2 },
  warning: { cls: "bg-amber-50 border-amber-200 text-amber-900", Icon: AlertTriangle },
  info: { cls: "bg-white border-gray-200 text-gray-900", Icon: Info },
} as const;

export function Alert({
  tone,
  children,
  className = "",
}: {
  tone: keyof typeof TONS;
  children: React.ReactNode;
  className?: string;
}) {
  const { cls, Icon } = TONS[tone];
  return (
    <div className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm ${cls} ${className}`}>
      <Icon className="h-4 w-4 mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
