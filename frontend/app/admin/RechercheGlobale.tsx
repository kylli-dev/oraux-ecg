"use client";

// Recherche globale de l'espace admin (Ctrl+K) : candidats, examinateurs, surveillants,
// plannings et sections, par nom, prénom, e-mail ou code d'accès — et, pour les candidats et
// examinateurs, par date d'oral (le candidat aussi par le nom de ses examinateurs). Chaque
// résultat affiche ce contexte en 2e ligne (jour d'oral, examinateurs). Les listes sont chargées
// à l'ouverture ; un choix ouvre l'écran concerné (voir allerRecherche dans page.tsx).
// Sans texte tapé : les derniers éléments ouverts (« Récents », retenus dans ce navigateur),
// puis les sections.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, Clock, GraduationCap, LayoutList, Search, Shield, Users } from "lucide-react";

type Personne = { id: number; nom: string; prenom: string; email?: string | null; code_acces?: string | null };
type CandidatBrut = Personne & { planning_id: number; statut?: string };
type PlanningBrut = { id: number; nom: string; date_debut: string; date_fin: string };

export type ResultatRecherche =
  | { type: "section"; key: string; label: string }
  | { type: "planning"; id: number; nom: string }
  | { type: "candidat"; id: number; planningId: number; nom: string; prenom: string }
  | { type: "examinateur"; id: number; nom: string; prenom: string }
  | { type: "surveillant"; id: number; nom: string; prenom: string };

// `contexte` : 2e ligne du résultat (jour d'oral et examinateurs du candidat ; prochain et
// dernier oral de l'examinateur) — GET /admin/recherche/contexte (backend api/recherche.py)
type Ligne = { r: ResultatRecherche; titre: string; detail: string; contexte?: string; texte: string };

type ContexteRecherche = {
  candidats: Record<string, { date: string; examinateurs: { matiere: string; heure: string; nom: string; prenom: string }[] }>;
  examinateurs: Record<string, {
    prochain: { date: string; nb_candidats: number } | null;
    dernier: { date: string; nb_candidats: number } | null;
  }>;
};

// « lun. 7 déc. » et les formes tapées le plus souvent pour retrouver une date
const jourCourt = (d: string) =>
  new Date(d + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
const formesDate = (d: string) => {
  const x = new Date(d + "T12:00:00");
  const [a, m, j] = d.split("-");
  return [
    `${j}/${m}`, `${j}/${m}/${a}`, d,
    x.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" }),
  ].join(" ");
};
const nomCourt = (nom: string, prenom: string) => `${nom}${prenom ? " " + prenom[0] + "." : ""}`;
const pluriel = (n: number, mot: string) => `${n} ${mot}${n > 1 ? "s" : ""}`;

const GROUPES: { type: ResultatRecherche["type"]; titre: string; icon: React.ElementType }[] = [
  { type: "candidat", titre: "Candidats", icon: Users },
  { type: "examinateur", titre: "Examinateurs", icon: GraduationCap },
  { type: "surveillant", titre: "Surveillants", icon: Shield },
  { type: "planning", titre: "Plannings", icon: CalendarDays },
  { type: "section", titre: "Sections", icon: LayoutList },
];
const PAR_GROUPE = 6;

// Derniers éléments ouverts depuis la recherche, du plus récent au plus ancien
const CLE_RECENTS = "admin:recherche:recents";
const MAX_RECENTS = 8;
type Recent = { r: ResultatRecherche; titre: string; detail: string };
const cleResultat = (r: ResultatRecherche) => `${r.type}-${"id" in r ? r.id : r.key}`;
function lireRecents(): Recent[] {
  try {
    const v = JSON.parse(localStorage.getItem(CLE_RECENTS) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => x && x.r && x.r.type && x.titre) : [];
  } catch { return []; }
}
function ecrireRecents(liste: Recent[]) {
  try { localStorage.setItem(CLE_RECENTS, JSON.stringify(liste.slice(0, MAX_RECENTS))); } catch { /* stockage indisponible */ }
}
const ICONE_TYPE: Record<ResultatRecherche["type"], React.ElementType> = {
  candidat: Users, examinateur: GraduationCap, surveillant: Shield, planning: CalendarDays, section: LayoutList,
};

// Minuscules sans accents : « Héloïse » se trouve en tapant « heloise »
const normaliser = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export default function RechercheGlobale({ get, sections, onChoisir, onFermer }: {
  get: <T>(p: string) => Promise<T>;
  sections: { key: string; label: string }[];
  onChoisir: (r: ResultatRecherche) => void;
  onFermer: () => void;
}) {
  const [texte, setTexte] = useState("");
  const [lignes, setLignes] = useState<Ligne[] | null>(null);
  const [actif, setActif] = useState(0);
  const [recents, setRecents] = useState<Recent[]>(lireRecents);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const nomsPlannings: Record<number, string> = {};
    Promise.all([
      get<PlanningBrut[]>("plannings/").catch(() => []),
      get<CandidatBrut[]>("candidats/").catch(() => []),
      get<Personne[]>("examinateurs/").catch(() => []),
      get<Personne[]>("surveillants/").catch(() => []),
      // Contexte facultatif : si la route échoue, la recherche marche comme avant
      get<ContexteRecherche>("recherche/contexte").catch(() => ({ candidats: {}, examinateurs: {} }) as ContexteRecherche),
    ]).then(([ps, cands, exs, survs, ctx]) => {
      ps.forEach((p) => { nomsPlannings[p.id] = p.nom; });
      const personne = (p: Personne) => [p.prenom, p.nom, p.nom, p.email ?? "", p.code_acces ?? ""].join(" ");
      setLignes([
        ...cands.map((c) => {
          // Jour d'oral + examinateurs : on retrouve aussi le candidat en tapant la date
          // (« 07/12 », « lundi 7 décembre ») ou le nom d'un de ses examinateurs
          const oral = ctx.candidats[c.id];
          const exam = oral?.examinateurs ?? [];
          return {
            r: { type: "candidat" as const, id: c.id, planningId: c.planning_id, nom: c.nom, prenom: c.prenom },
            titre: `${c.nom} ${c.prenom}`, detail: [nomsPlannings[c.planning_id], c.email].filter(Boolean).join(" · "),
            contexte: oral
              ? `Oral le ${jourCourt(oral.date)}` + (exam.length
                  ? " · " + exam.map((x) => `${x.matiere} ${x.heure} : ${nomCourt(x.nom, x.prenom)}`).join(" · ")
                  : " · examinateurs non affectés")
              : undefined,
            texte: normaliser([personne(c), oral ? formesDate(oral.date) : "", ...exam.map((x) => `${x.nom} ${x.prenom}`)].join(" ")),
          };
        }),
        ...exs.map((e) => {
          const ox = ctx.examinateurs[e.id];
          const morceaux = [
            ox?.prochain && `Prochain oral le ${jourCourt(ox.prochain.date)} (${pluriel(ox.prochain.nb_candidats, "candidat")})`,
            ox?.dernier && `dernier le ${jourCourt(ox.dernier.date)} (${pluriel(ox.dernier.nb_candidats, "candidat")})`,
          ].filter(Boolean) as string[];
          return {
            r: { type: "examinateur" as const, id: e.id, nom: e.nom, prenom: e.prenom },
            titre: `${e.nom} ${e.prenom}`, detail: e.email ?? "",
            contexte: morceaux.length ? morceaux.join(" · ").replace(/^dernier/, "Dernier") : undefined,
            texte: normaliser([personne(e), ox?.prochain ? formesDate(ox.prochain.date) : "", ox?.dernier ? formesDate(ox.dernier.date) : ""].join(" ")),
          };
        }),
        ...survs.map((s) => ({
          r: { type: "surveillant" as const, id: s.id, nom: s.nom, prenom: s.prenom },
          titre: `${s.nom} ${s.prenom}`, detail: s.email ?? "", texte: normaliser(personne(s)),
        })),
        ...ps.map((p) => ({
          r: { type: "planning" as const, id: p.id, nom: p.nom },
          titre: p.nom, detail: `du ${p.date_debut.split("-").reverse().join("/")} au ${p.date_fin.split("-").reverse().join("/")}`,
          texte: normaliser(p.nom),
        })),
        ...sections.map((s) => ({
          r: { type: "section" as const, key: s.key, label: s.label },
          titre: s.label, detail: "Section", texte: normaliser(s.label),
        })),
      ]);
    });
  }, [get, sections]);

  // Tous les mots tapés doivent apparaître (dans n'importe quel ordre). Sans texte : les
  // récents (avec leurs informations à jour quand l'élément existe encore), puis les sections.
  const blocs = useMemo(() => {
    if (!lignes) return [];
    const mots = normaliser(texte).split(/\s+/).filter(Boolean);
    if (!mots.length) {
      const parCle = new Map(lignes.map((l) => [cleResultat(l.r), l]));
      const rec: Ligne[] = recents
        .filter((x) => x.r.type === "section" || parCle.has(cleResultat(x.r)))
        .map((x) => parCle.get(cleResultat(x.r)) ?? { ...x, texte: "" });
      const sectionsSeules = lignes.filter((l) => l.r.type === "section");
      return [
        ...(rec.length ? [{ cle: "recents", titre: "Récents", lignes: rec }] : []),
        { cle: "section", titre: "Sections", lignes: sectionsSeules },
      ].filter((b) => b.lignes.length);
    }
    const trouvees = lignes.filter((l) => mots.every((m) => l.texte.includes(m)));
    return GROUPES.map((g) => ({
      cle: g.type, titre: g.titre, lignes: trouvees.filter((l) => l.r.type === g.type).slice(0, PAR_GROUPE),
    })).filter((b) => b.lignes.length);
  }, [lignes, texte, recents]);
  const resultats = useMemo(() => blocs.flatMap((b) => b.lignes), [blocs]);

  const choisir = (l: Ligne | undefined) => {
    if (!l) return;
    const cle = cleResultat(l.r);
    const suite = [{ r: l.r, titre: l.titre, detail: l.detail }, ...lireRecents().filter((x) => cleResultat(x.r) !== cle)];
    ecrireRecents(suite);
    onChoisir(l.r);
  };
  const effacerRecents = () => { ecrireRecents([]); setRecents([]); setActif(0); inputRef.current?.focus(); };

  const clavier = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); onFermer(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setActif((a) => Math.min(a + 1, resultats.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActif((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); choisir(resultats[actif]); }
  };

  let index = -1;
  return (
    <div className="fixed inset-0 z-[100] bg-black/40 flex items-start justify-center px-4 pt-[12vh]" onMouseDown={onFermer}>
      <div
        className="w-full max-w-2xl rounded-2xl bg-white text-gray-900 shadow-2xl overflow-hidden"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Recherche"
      >
        <div className="flex items-center gap-3 px-4 border-b border-black/10">
          <Search className="h-4 w-4 text-gray-700 shrink-0" />
          <input aria-label="Candidat, examinateur, date d'oral (07/12), section"
            ref={inputRef}
            value={texte}
            onChange={(e) => { setTexte(e.target.value); setActif(0); }}
            onKeyDown={clavier}
            placeholder="Candidat, examinateur, date d'oral (07/12), section…"
            className="flex-1 py-3.5 text-sm bg-transparent outline-none placeholder:text-gray-700"
          />
          <kbd className="text-[11px] font-semibold text-gray-700 border border-black/15 rounded px-1.5 py-0.5">Échap</kbd>
        </div>
        <div className="max-h-[60vh] overflow-y-auto py-2">
          {lignes === null ? (
            <p className="px-4 py-6 text-sm text-gray-700 text-center">Chargement…</p>
          ) : resultats.length === 0 ? (
            <p className="px-4 py-6 text-sm text-gray-700 text-center">Aucun résultat pour « {texte} »</p>
          ) : (
            blocs.map((b) => {
              const estRecents = b.cle === "recents";
              return (
                <div key={b.cle} className="mb-1">
                  <p className="flex items-center px-4 pt-2 pb-1 text-[11px] uppercase tracking-widest font-semibold text-gray-700">
                    {estRecents && <Clock className="h-3 w-3 mr-1.5" />}
                    {b.titre}
                    {estRecents && (
                      <button
                        type="button"
                        onClick={effacerRecents}
                        className="ml-auto normal-case tracking-normal text-[11px] font-medium text-gray-800 hover:text-black underline underline-offset-2"
                      >
                        Effacer
                      </button>
                    )}
                  </p>
                  {b.lignes.map((l) => {
                    index++;
                    const i = index;
                    const Icon = ICONE_TYPE[l.r.type];
                    return (
                      <button
                        key={cleResultat(l.r)}
                        type="button"
                        onMouseEnter={() => setActif(i)}
                        onClick={() => choisir(l)}
                        className={`w-full flex items-start gap-3 px-4 py-2 text-left ${actif === i ? "bg-[#C62828]/[0.08]" : ""}`}
                      >
                        <Icon className="h-4 w-4 shrink-0 text-[#C62828] mt-0.5" />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-3">
                            <span className="text-sm font-medium truncate">{l.titre}</span>
                            <span className="ml-auto text-xs text-gray-700 truncate">{l.detail}</span>
                          </span>
                          {l.contexte && (
                            <span className="block text-xs text-gray-800 truncate mt-0.5" title={l.contexte}>{l.contexte}</span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
        <div className="px-4 py-2 border-t border-black/10 text-[11px] text-gray-700 flex gap-4">
          <span>↑ ↓ pour naviguer</span><span>Entrée pour ouvrir</span>
        </div>
      </div>
    </div>
  );
}
