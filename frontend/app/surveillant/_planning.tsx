"use client";

// Planning du surveillant, en deux pages distinctes qui partagent ce composant :
// « Liste & présences » (/surveillant/planning) et « Emploi du temps »
// (/surveillant/emploi-du-temps).

import { contientMots } from "../rechercheTexte";
import { API_ESPACE } from "../_espace/api";
import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  Loader2, Clock, Download, AlertTriangle, CheckCircle, CalendarDays, MapPin, Search,
  CalendarRange, User, FileText, ChevronLeft, ChevronRight, X,
} from "lucide-react";
import { RED, PageHeader, Alert } from "./_ui";
import { journeeLaPlusProche } from "../_espace/ui";
import { EmploiDuTemps, type CreneauEdt, type LegendeEdt, type TeinteEdt } from "../_espace/EmploiDuTemps";
import { BlocIncident, BlocProbleme, BoutonsPointage, etatPointage, heureArrivee, pointer } from "./_pointage";

const sallesDe = (eps: { salle_intitule: string | null; salle_preparation_intitule: string | null }[]) =>
  [...new Set(eps.flatMap((e) => [e.salle_intitule, e.salle_preparation_intitule]).filter((x): x is string => !!x))].sort();

const API = API_ESPACE;

type Epreuve = {
  id: number;
  date: string;
  matiere: string;
  heure_debut: string;
  heure_fin: string;
  preparation_minutes: number | null;
  statut: string;
  candidat_id: number | null;
  candidat_nom: string | null;
  candidat_prenom: string | null;
  salle_intitule: string | null;
  salle_preparation_intitule: string | null;
  planche_nom: string | null;
  examinateur_nom: string | null;
  examinateur_prenom: string | null;
  presence_le?: string | null; // heure d'arrivée pointée (ISO UTC)
  incident?: string | null;
  incident_le?: string | null;
  // Créneau à deux surveillants : rôle de la personne connectée et son binôme
  est_second_surveillant?: boolean;
  co_surveillant?: string | null;
};

function authHeaders() {
  const token = sessionStorage.getItem("surveillant_token") ?? "";
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

function formatDate(d: string) {
  return new Date(d + "T12:00:00").toLocaleDateString("fr-FR", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });
}

function heurePrepa(heure_debut: string, prep_min: number): string {
  const [h, m] = heure_debut.split(":").map(Number);
  const total = ((h * 60 + m - prep_min) % 1440 + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

// ── Vue « Emploi du temps » (composant partagé : app/_espace/EmploiDuTemps.tsx) ──
const TEINTES: Record<"attendu" | "present" | "absent" | "libre", TeinteEdt> = {
  attendu: { fond: "#FDF2F2", barre: RED },
  present: { fond: "#F0FDF4", barre: "#16A34A" },
  absent: { fond: "#FFFBEB", barre: "#D97706" },
  libre: { fond: "#FFFFFF", barre: "#9CA3AF" },
};

const LEGENDE_EDT: LegendeEdt[] = [
  { label: "Candidat attendu", teinte: TEINTES.attendu },
  { label: "Présent", teinte: TEINTES.present },
  { label: "Absent", teinte: TEINTES.absent },
  { label: "Créneau libre", teinte: TEINTES.libre, libre: true },
];

function versCreneauEdt(ep: Epreuve): CreneauEdt {
  const nom = ep.candidat_id ? `${ep.candidat_prenom ?? ""} ${ep.candidat_nom ?? ""}`.trim() : "Créneau libre";
  const etat = !ep.candidat_id ? "libre" : ep.statut === "ABSENT" ? "absent" : ep.presence_le ? "present" : "attendu";
  return {
    id: ep.id,
    date: ep.date,
    heure_debut: ep.heure_debut,
    heure_fin: ep.heure_fin,
    preparation_minutes: ep.preparation_minutes,
    titre: nom,
    detail: ep.matiere,
    badge:
      etat === "present" ? { texte: `✓ ${heureArrivee(ep)}`, couleur: "#166534", fond: "#DCFCE7" }
      : etat === "absent" ? { texte: "Absent", couleur: "#92400E", fond: "#FEF3C7" }
      : null,
    alerte: ep.incident ? `Incident : ${ep.incident}` : null,
    salle: ep.salle_intitule,
    libre: etat === "libre",
    infobulle: `${ep.heure_debut} – ${ep.heure_fin} · ${ep.matiere} · ${nom}${ep.salle_intitule ? ` · Salle ${ep.salle_intitule}` : ""}`
      + (etat === "present" ? ` · arrivé à ${heureArrivee(ep)}` : etat === "absent" ? " · absent" : ""),
    teinte: TEINTES[etat],
  };
}

export function PlanningSurveillant({ vue }: { vue: "liste" | "edt" }) {
  const router = useRouter();
  const [epreuves, setEpreuves] = useState<Epreuve[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filterDate, setFilterDate] = useState("");
  const [searchCandidat, setSearchCandidat] = useState("");
  const [filtreMatiere, setFiltreMatiere] = useState("");
  // Créneaux avec un candidat assigné, ou encore libres. Liste de pointage : seulement ceux
  // avec candidat par défaut (rien à pointer sur un créneau libre) ; l'emploi du temps
  // montre tout, les créneaux libres y donnent la vue de la journée.
  const [filtreCandidat, setFiltreCandidat] = useState<"" | "avec" | "sans">(vue === "liste" ? "avec" : "");
  const [toggling, setToggling] = useState<Set<number>>(new Set());
  const [exporting, setExporting] = useState(false);
  // Créneau mis en évidence à l'arrivée depuis l'emploi du temps (?creneau=ID)
  const [surligne, setSurligne] = useState<number | null>(null);
  const [creneauDemande, setCreneauDemande] = useState<number | null>(null);

  useEffect(() => {
    if (vue !== "liste") return;
    const id = Number(new URLSearchParams(window.location.search).get("creneau"));
    if (id) setCreneauDemande(id);
  }, [vue]);

  // Une fois les créneaux chargés : journée du créneau, défilement jusqu'à lui et mise en
  // évidence pendant quelques secondes
  useEffect(() => {
    if (!creneauDemande || epreuves.length === 0) return;
    const ep = epreuves.find((e) => e.id === creneauDemande);
    setCreneauDemande(null);
    if (!ep) return;
    setFilterDate(ep.date);
    setSurligne(ep.id);
    setTimeout(() => document.getElementById(`ep-${ep.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 300);
    setTimeout(() => setSurligne((s) => (s === ep.id ? null : s)), 3000);
  }, [creneauDemande, epreuves]);

  // Au premier chargement : journée la plus proche (aujourd'hui, sinon la prochaine, sinon
  // la dernière passée) plutôt que tous les jours, trop lourd à afficher avec beaucoup de
  // créneaux. Pas d'option « Tous les jours » : le pointage ne se fait que le jour de
  // l'épreuve, une journée est donc toujours sélectionnée. Arrivée sur un créneau précis :
  // c'est sa journée qui est retenue (effet ci-dessus).
  const [dateInitialisee, setDateInitialisee] = useState(false);
  useEffect(() => {
    if (dateInitialisee || epreuves.length === 0) return;
    setDateInitialisee(true);
    if (creneauDemande) return;
    const avecCandidat = epreuves.filter((e) => e.candidat_id).map((e) => e.date);
    setFilterDate(journeeLaPlusProche(avecCandidat.length ? avecCandidat : epreuves.map((e) => e.date)));
  }, [epreuves, dateInitialisee, creneauDemande]);

  // Clic sur un bloc de l'emploi du temps : ouvre Liste & présences sur ce créneau
  function allerAuCreneau(id: number) {
    router.push(`/surveillant/planning?creneau=${id}`);
  }

  // Chargement : le serveur (offre gratuite Render) peut mettre jusqu'à une minute à
  // redémarrer après une période d'inactivité. On l'indique après quelques secondes,
  // on abandonne après 90 s avec un bouton « Réessayer », et une réponse en erreur
  // affiche un message au lieu de laisser la page tourner sans explication.
  const [lent, setLent] = useState(false);
  // Serveur momentanément indisponible (redémarrage de Render…) : nouvel essai automatique
  const nouvelEssai = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (nouvelEssai.current) clearTimeout(nouvelEssai.current); }, []);
  const load = useCallback(async () => {
    const token = sessionStorage.getItem("surveillant_token");
    if (!token) { router.replace("/surveillant"); return; }
    if (nouvelEssai.current) { clearTimeout(nouvelEssai.current); nouvelEssai.current = null; }
    setLoading(true);
    setError("");
    setLent(false);
    const controleur = new AbortController();
    const delaiMax = setTimeout(() => controleur.abort(), 90_000);
    const delaiLent = setTimeout(() => setLent(true), 5_000);
    try {
      const res = await fetch(`${API}/surveillant/me/epreuves`, { headers: authHeaders(), signal: controleur.signal });
      if (res.status === 401) { sessionStorage.removeItem("surveillant_token"); router.replace("/surveillant"); return; }
      if (res.status === 429 || res.status >= 500) {
        nouvelEssai.current = setTimeout(() => { load(); }, 10_000);
        throw new Error("Le serveur redémarre. Nouvel essai automatique dans quelques secondes…");
      }
      if (!res.ok) throw new Error(`Erreur serveur (${res.status}). Réessayez dans quelques instants.`);
      const data = await res.json();
      if (!Array.isArray(data)) throw new Error("Réponse inattendue du serveur.");
      setEpreuves(data);
    } catch (e: unknown) {
      // AbortError : délai de 90 s dépassé ; TypeError : échec réseau de fetch
      setError(
        e instanceof DOMException && e.name === "AbortError"
          ? "Le serveur ne répond pas. Vérifiez votre connexion puis réessayez."
          : e instanceof TypeError || !(e instanceof Error)
            ? "Impossible de contacter le serveur. Vérifiez votre connexion puis réessayez."
            : e.message,
      );
    } finally {
      clearTimeout(delaiMax);
      clearTimeout(delaiLent);
      setLent(false);
      setLoading(false);
    }
  }, [router]);

  useEffect(() => { load(); }, [load]);

  async function pointerEpreuve(ep: Epreuve, cible: "present" | "absent") {
    setToggling((s) => new Set(s).add(ep.id));
    try {
      const erreur = await pointer(ep, cible);
      // Erreur : on recharge quand même, l'écran a pu ne plus refléter ce qui est enregistré
      if (erreur) { await load(); setError(erreur); return; }
      await load();
    } finally { setToggling((s) => { const n = new Set(s); n.delete(ep.id); return n; }); }
  }

  async function handleExport() {
    setExporting(true);
    const token = sessionStorage.getItem("surveillant_token") ?? "";
    try {
      // L'export reprend exactement les créneaux affichés (jour, matière, candidat, recherche)
      const ids = filtered.map((e) => e.id).join(",");
      const r = await fetch(`${API}/surveillant/me/epreuves/export?ids=${ids}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) { setError("Erreur export"); return; }
      const blob = await r.blob();
      const cd = r.headers.get("content-disposition") ?? "";
      const match = cd.match(/filename="([^"]+)"/);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = match?.[1] ?? "surveillance.xlsx";
      a.click();
    } catch { setError("Erreur export"); }
    finally { setExporting(false); }
  }

  const dates = [...new Set(epreuves.map((e) => e.date))].sort();

  // Compteurs du filtre « candidat » : sur la journée affichée
  const matieres = [...new Set(epreuves.map((e) => e.matiere).filter(Boolean))].sort((a, b) => a.localeCompare(b, "fr"));
  const duJourAffiche = epreuves.filter((e) =>
    (!filterDate || e.date === filterDate) && (!filtreMatiere || e.matiere === filtreMatiere));
  const nbAvecCandidat = duJourAffiche.filter((e) => e.candidat_id).length;

  const filtered = epreuves.filter((e) => {
    if (filterDate && e.date !== filterDate) return false;
    if (filtreMatiere && e.matiere !== filtreMatiere) return false;
    if (filtreCandidat === "avec" && !e.candidat_id) return false;
    if (filtreCandidat === "sans" && e.candidat_id) return false;
    if (searchCandidat.trim()) {
      const q = searchCandidat.trim().toLowerCase();
      const nom = `${e.candidat_prenom ?? ""} ${e.candidat_nom ?? ""}`.toLowerCase();
      if (!contientMots(nom, q)) return false;
    }
    return true;
  });

  const byDate = filtered.reduce<Record<string, Epreuve[]>>((acc, e) => {
    (acc[e.date] ??= []).push(e);
    return acc;
  }, {});

  // Résumé des présences de la journée affichée (la liste ne montre qu'une journée)
  const duJour = epreuves.filter((e) => e.candidat_id && (!filterDate || e.date === filterDate));
  const attendus = duJour.length;
  const absents = duJour.filter((e) => e.statut === "ABSENT").length;
  const presents = duJour.filter((e) => etatPointage(e) === "present").length;
  // Créneaux terminés dont le candidat n'a été pointé ni présent ni absent
  const termine = (e: Epreuve) => new Date(`${e.date}T${e.heure_fin.slice(0, 5)}:00`) < new Date();
  const nonPointes = duJour.filter((e) => etatPointage(e) === "attendu" && termine(e)).length;

  // Filtre par jour : une liste déroulante avec jour précédent / suivant, plutôt qu'une
  // rangée de pastilles qui s'allongeait avec le nombre de dates
  const aujourdhui = new Date().toLocaleDateString("sv-SE"); // AAAA-MM-JJ, heure locale
  const indexDate = filterDate ? dates.indexOf(filterDate) : -1;
  const libelleJour = (d: string) => {
    const t = new Date(d + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
    return t.charAt(0).toUpperCase() + t.slice(1);
  };
  const flecheCls =
    "h-full px-2.5 grid place-items-center text-gray-900 hover:bg-gray-50 transition disabled:opacity-30 disabled:hover:bg-transparent";

  return (
    // L'emploi du temps prend toute la largeur de l'écran (une colonne par salle)
    <div className={`${vue === "edt" ? "max-w-[1800px]" : "max-w-4xl"} mx-auto px-4 sm:px-6 py-10`}>
      <PageHeader
        icon={vue === "edt" ? <CalendarRange className="h-6 w-6" /> : <CalendarDays className="h-6 w-6" />}
        title={vue === "edt" ? "Emploi du temps" : "Liste & présences"}
        subtitle={vue === "edt"
          ? "Vue d'ensemble de vos créneaux de surveillance, jour par jour."
          : "Vos créneaux de surveillance, pour pointer les présents et les absents."}
        actions={
          <button
            onClick={handleExport}
            disabled={exporting || filtered.length === 0}
            title={`Exporter les ${filtered.length} créneau${filtered.length > 1 ? "x" : ""} affiché${filtered.length > 1 ? "s" : ""}`}
            className="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg border bg-white font-medium hover:bg-red-50 transition disabled:opacity-40"
            style={{ borderColor: RED + "55", color: RED }}
          >
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Exporter Excel
          </button>
        }
      />

      <div className="space-y-6">
        {error && (
          <Alert tone="error">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{error}</span>
              <button
                onClick={() => load()}
                disabled={loading}
                className="text-sm font-semibold underline underline-offset-2 disabled:opacity-50"
              >
                Réessayer
              </button>
            </div>
          </Alert>
        )}

        {/* ── Résumé ── */}
        {!loading && epreuves.length > 0 && (
          <div className={`grid gap-3 ${nonPointes > 0 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3"}`}>
            {[
              { label: "Candidats attendus", valeur: attendus, cls: "text-gray-900" },
              { label: "Présents", valeur: presents, cls: presents ? "text-green-800" : "text-gray-900" },
              { label: "Absents", valeur: absents, cls: absents ? "text-amber-800" : "text-gray-900" },
              ...(nonPointes > 0 ? [{ label: "Non pointés", valeur: nonPointes, cls: "text-orange-700", alerte: true }] : []),
            ].map((r) => (
              <div
                key={r.label}
                title={"alerte" in r ? "Créneaux terminés : candidat pointé ni présent ni absent" : undefined}
                className={`rounded-2xl border shadow-sm px-4 py-3 ${"alerte" in r ? "bg-orange-50 border-orange-200" : "bg-white border-black/5"}`}
              >
                <p className="text-[11px] font-medium uppercase tracking-wide text-gray-700">{r.label}</p>
                <p className={`text-2xl font-bold tabular-nums ${r.cls}`}>{r.valeur}</p>
              </div>
            ))}
          </div>
        )}

        {/* ── Filtres ── */}
        {!loading && epreuves.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-700 pointer-events-none" />
              <input
                type="text"
                value={searchCandidat}
                onChange={(e) => setSearchCandidat(e.target.value)}
                placeholder="Rechercher un candidat…"
                className="w-full h-10 pl-9 pr-9 rounded-xl border border-gray-300 bg-white text-sm text-gray-900 placeholder:text-gray-600 focus:outline-none focus:ring-2 focus:border-transparent"
                style={{ "--tw-ring-color": RED } as React.CSSProperties}
              />
              {searchCandidat && (
                <button
                  onClick={() => setSearchCandidat("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md text-gray-700 hover:bg-gray-100"
                  aria-label="Effacer la recherche"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {dates.length > 1 && (
              <div className="flex items-stretch h-10 rounded-xl border border-gray-300 bg-white overflow-hidden">
                <button
                  onClick={() => setFilterDate(dates[indexDate - 1])}
                  disabled={indexDate <= 0}
                  className={flecheCls}
                  aria-label="Jour précédent"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <select
                  value={filterDate}
                  onChange={(e) => setFilterDate(e.target.value)}
                  className="border-x border-gray-300 bg-white px-3 text-sm font-medium text-gray-900 focus:outline-none cursor-pointer"
                  aria-label="Jour"
                >
                  {dates.map((d) => (
                    <option key={d} value={d}>
                      {libelleJour(d)}{d === aujourdhui ? " — aujourd'hui" : ""}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => setFilterDate(dates[indexDate + 1])}
                  disabled={indexDate >= dates.length - 1}
                  className={flecheCls}
                  aria-label="Jour suivant"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            )}

            {matieres.length > 1 && (
              <select
                value={filtreMatiere}
                onChange={(e) => setFiltreMatiere(e.target.value)}
                className="h-10 rounded-xl border border-gray-300 bg-white px-3 text-sm font-medium text-gray-900 focus:outline-none focus:ring-2 focus:border-transparent cursor-pointer"
                style={{ "--tw-ring-color": RED } as React.CSSProperties}
                aria-label="Matière"
              >
                <option value="">Toutes les matières</option>
                {matieres.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            )}

            {dates.includes(aujourdhui) && filterDate !== aujourdhui && (
              <button
                onClick={() => setFilterDate(aujourdhui)}
                className="h-10 px-3 rounded-xl border text-sm font-semibold bg-white hover:bg-red-50 transition"
                style={{ borderColor: RED + "55", color: RED }}
              >
                Aujourd&apos;hui
              </button>
            )}

            {/* Créneaux avec un candidat assigné, ou encore libres (journée affichée) */}
            <div className="flex items-stretch h-10 rounded-xl border border-gray-300 bg-white overflow-hidden" role="group" aria-label="Filtrer par candidat">
              {([
                ["", `Tous (${duJourAffiche.length})`],
                ["avec", `Avec candidat (${nbAvecCandidat})`],
                ["sans", `Sans candidat (${duJourAffiche.length - nbAvecCandidat})`],
              ] as const).map(([v, label], i) => (
                <button
                  key={v}
                  onClick={() => setFiltreCandidat(v)}
                  aria-pressed={filtreCandidat === v}
                  className={`px-3 text-sm font-medium whitespace-nowrap transition ${i > 0 ? "border-l border-gray-300" : ""} ${
                    filtreCandidat === v ? "text-white" : "text-gray-900 hover:bg-gray-50"
                  }`}
                  style={filtreCandidat === v ? { backgroundColor: RED } : undefined}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ── Créneaux ── */}
        {loading ? (
          <div className="flex flex-col items-center gap-3 py-20 text-center">
            <Loader2 className="h-6 w-6 animate-spin" style={{ color: RED }} />
            {lent && (
              <p className="text-sm text-gray-800 max-w-xs">
                Le serveur redémarre après une période d&apos;inactivité — cela peut prendre jusqu&apos;à une minute…
              </p>
            )}
          </div>
        ) : error && epreuves.length === 0 ? null : epreuves.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-gray-300 bg-white p-16 text-center">
            <Clock className="h-10 w-10 mx-auto mb-3" style={{ color: RED }} />
            <p className="text-base font-semibold text-gray-900">Aucune épreuve assignée</p>
            <p className="text-sm text-gray-700 mt-1">Vos créneaux de surveillance apparaîtront ici dès leur affectation.</p>
          </div>
        ) : Object.keys(byDate).length === 0 ? (
          <div className="rounded-2xl border border-dashed border-gray-300 bg-white p-10 text-center">
            <p className="text-sm font-medium text-gray-900">Aucun résultat pour cette sélection</p>
          </div>
        ) : vue === "edt" ? (
          <EmploiDuTemps
            creneaux={filtered.map(versCreneauEdt)}
            legende={LEGENDE_EDT}
            consigne="Cliquez sur un créneau pour gérer la présence"
            titrePleinEcran="Mon emploi du temps de surveillance"
            onSelect={allerAuCreneau}
          />
        ) : (
          <div className="space-y-8">
            {Object.entries(byDate).sort(([a], [b]) => a.localeCompare(b)).map(([date, eps]) => (
              <section key={date}>
                <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900 uppercase tracking-wide mb-3">
                  <CalendarDays className="h-4 w-4" style={{ color: RED }} />
                  <span>{formatDate(date)}</span>
                  <span className="ml-auto text-xs font-medium normal-case tracking-normal text-gray-700">
                    {eps.length} créneau{eps.length > 1 ? "x" : ""}
                  </span>
                </h2>
                {/* Problème de la journée ou d'une salle, sans candidat (jours passés exclus) */}
                {date >= new Date().toLocaleDateString("sv-SE") && (
                  <div className="mb-3">
                    <BlocProbleme date={date} salles={sallesDe(eps)} />
                  </div>
                )}
                <div className="bg-white rounded-2xl border border-black/5 shadow-sm overflow-hidden divide-y divide-gray-100">
                  {eps.map((ep, idx) => {
                    const isAbsent = ep.statut === "ABSENT";
                    const binome = (e: Epreuve) => `${e.est_second_surveillant ? 2 : 1}|${e.co_surveillant ?? ""}`;
                    const montrerBinome = (ep.est_second_surveillant || !!ep.co_surveillant) && (idx === 0 || binome(eps[idx - 1]) !== binome(ep));
                    const isEmpty = !ep.candidat_id;
                    const busy = toggling.has(ep.id);

                    return (
                      <div
                        key={ep.id}
                        id={`ep-${ep.id}`}
                        className={`flex gap-4 px-4 sm:px-5 py-5 transition-colors duration-700 ${
                          surligne === ep.id ? "bg-red-50" : isAbsent ? "bg-amber-50/50" : isEmpty ? "bg-gray-50/60" : ""
                        }`}
                      >
                        {/* Horaires */}
                        <div className="w-[4.5rem] sm:w-20 shrink-0 self-start text-center rounded-xl bg-gray-50 border border-gray-100 py-2.5 tabular-nums">
                          <p className="text-base sm:text-lg font-bold text-gray-900 leading-tight">{ep.heure_debut}</p>
                          <p className="text-xs text-gray-700">→ {ep.heure_fin}</p>
                          {ep.preparation_minutes ? (
                            <p className="mt-1.5 pt-1.5 border-t border-gray-200 text-[11px] text-gray-700">
                              Prépa<br /><span className="font-semibold text-gray-900">{heurePrepa(ep.heure_debut, ep.preparation_minutes)}</span>
                            </p>
                          ) : null}
                        </div>

                        <div className="flex-1 min-w-0 space-y-3">
                          {/* Candidat + présence */}
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            {ep.candidat_id ? (
                              <div>
                                <p className={`text-base ${isAbsent ? "line-through text-gray-700" : "text-gray-900"}`}>
                                  {ep.candidat_prenom} <span className="font-bold uppercase">{ep.candidat_nom}</span>
                                </p>
                                {isAbsent && (
                                  <span className="inline-flex items-center gap-1 mt-1 text-xs font-semibold border rounded-full px-2.5 py-0.5 bg-amber-50 border-amber-200 text-amber-900">
                                    <AlertTriangle className="h-3 w-3" /> Absent
                                  </span>
                                )}
                                {!isAbsent && ep.presence_le && (
                                  <span className="inline-flex items-center gap-1 mt-1 text-xs font-semibold border rounded-full px-2.5 py-0.5 bg-green-50 border-green-200 text-green-900">
                                    <CheckCircle className="h-3 w-3" /> Présent · arrivé à {heureArrivee(ep)}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <p className="text-sm text-gray-700 italic">Aucun candidat inscrit — créneau libre</p>
                            )}
                            {ep.candidat_id && (
                              <BoutonsPointage epreuve={ep} occupe={busy} onPointer={(cible) => pointerEpreuve(ep, cible)} />
                            )}
                          </div>

                          {/* Matière + salles */}
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className="text-xs font-semibold px-2.5 py-0.5 rounded-full"
                              style={{ backgroundColor: RED + "14", color: RED }}
                            >
                              {ep.matiere}
                            </span>
                            {ep.salle_preparation_intitule && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-gray-300 bg-white px-2.5 py-0.5 text-xs font-medium text-gray-900">
                                <MapPin className="h-3 w-3" />
                                Prépa {ep.salle_preparation_intitule}
                              </span>
                            )}
                            {ep.salle_intitule && (
                              <span
                                className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold text-gray-900"
                                style={{ borderColor: RED + "55", backgroundColor: RED + "0D" }}
                              >
                                <MapPin className="h-3 w-3" style={{ color: RED }} />
                                Salle {ep.salle_intitule}
                              </span>
                            )}
                          </div>

                          {/* Examinateur + sujet (+ rôle et binôme quand le créneau a deux surveillants) */}
                          {(ep.examinateur_nom || ep.planche_nom || montrerBinome) && (
                            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-gray-800">
                              {montrerBinome && (
                                <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-1">
                                  <span className="rounded-full border border-gray-300 bg-gray-50 px-2 py-0.5 text-xs font-semibold text-gray-900 whitespace-nowrap">
                                    {ep.est_second_surveillant ? "2ᵉ surveillant" : "1er surveillant"}
                                  </span>
                                  {ep.co_surveillant && <span>avec <span className="font-semibold text-gray-900">{ep.co_surveillant}</span></span>}
                                </span>
                              )}
                              {ep.examinateur_nom && (
                                <span className="inline-flex items-center gap-1.5">
                                  <User className="h-4 w-4 shrink-0 text-gray-700" />
                                  <span>Examinateur : <span className="font-semibold text-gray-900">{ep.examinateur_prenom} {ep.examinateur_nom}</span></span>
                                </span>
                              )}
                              {ep.planche_nom && (
                                <span className="inline-flex items-center gap-1.5">
                                  <FileText className="h-4 w-4 shrink-0 text-gray-700" />
                                  <span>Sujet : <span className="font-semibold text-gray-900">{ep.planche_nom}</span></span>
                                </span>
                              )}
                            </div>
                          )}

                          {/* Incident signalé sur le créneau : seulement avec un candidat (un
                              problème sans candidat passe par « Signaler un problème » de la journée) ;
                              un incident déjà saisi sur un créneau libre reste affiché */}
                          {(ep.candidat_id || ep.incident) && (
                            <BlocIncident key={`${ep.id}-${ep.incident ?? ""}`} epreuve={ep} onEnregistre={() => load()} />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
