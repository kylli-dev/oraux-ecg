"use client";

import { contientMots } from "../../rechercheTexte";
import React, { useState, useEffect, useCallback } from "react";
import { useToast, useConfirm } from "../Toast";
import {
  ChevronRight,
  Plus,
  Trash2,
  AlertTriangle,
  Shield,
  Key,
  Upload,
  Download,
  FileText,
  Loader2,
} from "lucide-react";
import { CredentialsModal, IdentifiantsGeneres } from "./identifiants";
import { AffectationSurveillants } from "./affectationSurveillants";
import {
  Btn,
  Empty,
  EpreuveFlat,
  ErrorMsg,
  Field,
  ImportExcelModal,
  Input,
  Modal,
  NavAffectationContext,
  Planning,
  Spinner,
  del,
  get,
  intentions,
  memoriserPlanning,
  patch,
  planningMemorise,
  post,
  useFiltre,
} from "./commun";

type Surveillant = {
  id: number;
  nom: string;
  prenom: string;
  email: string;
  actif: boolean;
  code_acces: string;
  actif_planning?: boolean | null; // null = non associé, true/false = actif/inactif pour ce planning
};

// Export CSV (séparateur « ; » + BOM : s'ouvre directement dans Excel en français).
// Les exports de cette page reprennent exactement ce qui est affiché (filtres compris).
function telechargerCsv(nomFichier: string, entetes: string[], lignes: (string | number | null | undefined)[][]) {
  const cell = (v: string | number | null | undefined) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const contenu = [entetes.map(cell).join(";"), ...lignes.map((l) => l.map(cell).join(";"))].join("\r\n");
  const blob = new Blob(["\ufeff" + contenu], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = nomFichier;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const jjmmaaaa = (d: string) => d.split("-").reverse().join("/");

// Données d'un export : les mêmes lignes servent au CSV et au PDF
type DonneesExport = {
  nom: string; // nom de fichier, sans extension
  titre: string;
  sousTitre?: string;
  entetes: string[];
  lignes: (string | number | null | undefined)[][];
};

// PDF généré par le serveur à partir des lignes affichées (tableau paysage, en-tête rouge)
async function telechargerPdf(d: DonneesExport) {
  const res = await fetch("/api/backend/surveillants/export-pdf", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      titre: d.titre,
      sous_titre: d.sousTitre ?? null,
      entetes: d.entetes,
      lignes: d.lignes.map((l) => l.map((v) => String(v ?? ""))),
      nom_fichier: d.nom,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail ?? "Erreur lors de la génération du PDF");
  }
  const blob = await res.blob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${d.nom}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Deux boutons : Excel (CSV) et PDF, sur les mêmes données
function BoutonsExport({ disabled, donnees, small }: { disabled?: boolean; donnees: () => DonneesExport; small?: boolean }) {
  const toast = useToast();
  const [pdfEnCours, setPdfEnCours] = useState(false);
  return (
    <>
      <Btn
        label="Excel"
        icon={Download}
        small={small}
        variant="ghost"
        disabled={disabled}
        onClick={() => { const d = donnees(); telechargerCsv(`${d.nom}.csv`, d.entetes, d.lignes); }}
      />
      <Btn
        label={pdfEnCours ? "PDF…" : "PDF"}
        icon={pdfEnCours ? Loader2 : FileText}
        small={small}
        variant="ghost"
        disabled={disabled || pdfEnCours}
        onClick={async () => {
          setPdfEnCours(true);
          try { await telechargerPdf(donnees()); }
          catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
          finally { setPdfEnCours(false); }
        }}
      />
    </>
  );
}

// ── Section : Surveillants ────────────────────────────────────────────────────

// ── Charge par surveillant ────────────────────────────────────────────────────
// Nombre de créneaux surveillés par personne (1er et 2ᵉ surveillant), pour équilibrer la
// charge. Lecture seule : l'affectation se fait dans Salles & surveillants.
function ChargeSurveillants({ planningId, surveillants }: { planningId: number; surveillants: Surveillant[] }) {
  const allerAffecter = React.useContext(NavAffectationContext);
  const [donnees, setDonnees] = useState<{ pid: number; epreuves: EpreuveFlat[] } | null>(null);
  const [filtreDate, setFiltreDate] = useFiltre("charge:date", "", planningId);
  const [ouvert, setOuvert] = useState<number | null>(null);

  useEffect(() => {
    let annule = false;
    get<EpreuveFlat[]>(`plannings/${planningId}/epreuves`)
      .then((eps) => { if (!annule) setDonnees({ pid: planningId, epreuves: eps }); })
      .catch(() => { if (!annule) setDonnees({ pid: planningId, epreuves: [] }); });
    return () => { annule = true; };
  }, [planningId]);

  if (!donnees || donnees.pid !== planningId) return <div className="p-8 text-center"><Spinner /></div>;

  const actives = donnees.epreuves.filter((e) => e.statut !== "ANNULEE");
  const dates = Array.from(new Set(actives.map((e) => e.date))).sort();
  const eps = actives.filter((e) => !filtreDate || e.date === filtreDate);
  const sansSurveillant = eps.filter((e) => e.surveillant_id == null && e.surveillant2_id == null).length;
  const hm = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };

  type Ligne = { s: Surveillant; premier: EpreuveFlat[]; second: EpreuveFlat[]; jours: number; chevauchements: number };
  const lignes: Ligne[] = surveillants
    .filter((s) => s.actif && s.actif_planning !== false)
    .map((s) => {
      const premier = eps.filter((e) => e.surveillant_id === s.id);
      const second = eps.filter((e) => e.surveillant2_id === s.id && e.surveillant_id !== s.id);
      const tous = [...premier, ...second];
      // Deux créneaux qui se recouvrent dans deux salles différentes : impossible à tenir
      let chevauchements = 0;
      for (let i = 0; i < tous.length; i++) for (let j = i + 1; j < tous.length; j++) {
        const a = tous[i], b = tous[j];
        if (a.date === b.date && a.salle_id !== b.salle_id
          && hm(a.heure_debut) < hm(b.heure_fin) && hm(b.heure_debut) < hm(a.heure_fin)) chevauchements++;
      }
      return { s, premier, second, jours: new Set(tous.map((e) => e.date)).size, chevauchements };
    })
    .sort((a, b) => (b.premier.length + b.second.length) - (a.premier.length + a.second.length)
      || a.s.nom.localeCompare(b.s.nom));

  const totaux = lignes.map((l) => l.premier.length + l.second.length);
  const max = Math.max(1, ...totaux);
  const moyenne = lignes.length ? totaux.reduce((a, b) => a + b, 0) / lignes.length : 0;
  const fmtJour = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={filtreDate}
          onChange={(e) => setFiltreDate(e.target.value)}
          className="border rounded-lg px-3 py-1.5 text-sm bg-white text-gray-900 focus:outline-none focus:ring-1 focus:ring-black/15"
        >
          <option value="">Tout le planning</option>
          {dates.map((d) => <option key={d} value={d}>{fmtJour(d)}</option>)}
        </select>
        <span className="text-sm text-gray-800">
          Moyenne : <strong>{moyenne.toFixed(1)}</strong> créneau(x) par surveillant actif
        </span>
        <span className="text-sm text-gray-800">Exporter :</span>
        <BoutonsExport
          small
          disabled={lignes.length === 0}
          donnees={() => {
            // Une ligne par créneau des surveillants affichés, sur la journée filtrée
            const rows: (string | number | null)[][] = [];
            for (const l of lignes) {
              const detail = [...l.premier.map((e) => ({ e, role: "1er surveillant" })), ...l.second.map((e) => ({ e, role: "2e surveillant" }))]
                .sort((a, b) => a.e.date.localeCompare(b.e.date) || a.e.heure_debut.localeCompare(b.e.heure_debut));
              if (detail.length === 0) rows.push([l.s.nom, l.s.prenom, l.s.email, "", "", "", "", "", "", "", 0]);
              for (const { e, role } of detail) {
                rows.push([
                  l.s.nom, l.s.prenom, l.s.email, jjmmaaaa(e.date), `${e.heure_debut.slice(0, 5)}–${e.heure_fin.slice(0, 5)}`,
                  e.matiere, e.salle_intitule ?? "", e.salle_preparation_intitule ?? "", role,
                  e.candidat_nom ? `${e.candidat_nom} ${e.candidat_prenom ?? ""}`.trim() : "", l.premier.length + l.second.length,
                ]);
              }
            }
            return {
              nom: `charge_surveillants${filtreDate ? `_${filtreDate}` : ""}`,
              titre: "Charge par surveillant",
              sousTitre: `${filtreDate ? `Journée du ${jjmmaaaa(filtreDate)}` : "Tout le planning"} · ${lignes.length} surveillant(s) · ${rows.filter((r) => r[3]).length} créneau(x)`,
              entetes: ["Nom", "Prénom", "Email", "Date", "Horaire", "Matière", "Salle", "Salle de préparation", "Rôle", "Candidat", "Total créneaux"],
              lignes: rows,
            };
          }}
        />
        {sansSurveillant > 0 && (
          <button
            type="button"
            onClick={() => allerAffecter({ manque: "surveillant", planningId, date: filtreDate || undefined })}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
            title="Ouvre Salles & surveillants, filtré sur les épreuves sans surveillant"
          >
            <AlertTriangle className="h-3.5 w-3.5" /> {sansSurveillant} épreuve(s) sans surveillant — affecter
          </button>
        )}
      </div>

      {lignes.length === 0 ? (
        <Empty message="Aucun surveillant actif sur ce planning" />
      ) : (
        <div className="bg-white rounded-2xl border border-black/5 shadow-sm overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-black/5 bg-black/[0.02] text-xs">
                <th className="text-left px-4 py-2 text-gray-700 font-medium">Surveillant</th>
                <th className="text-left px-4 py-2 text-gray-700 font-medium w-[40%]">Créneaux</th>
                <th className="text-right px-4 py-2 text-gray-700 font-medium">1er</th>
                <th className="text-right px-4 py-2 text-gray-700 font-medium">2ᵉ</th>
                <th className="text-right px-4 py-2 text-gray-700 font-medium">Journées</th>
              </tr>
            </thead>
            <tbody>
              {lignes.map((l) => {
                const total = l.premier.length + l.second.length;
                const ecart = total - moyenne;
                const detail = [...l.premier.map((e) => ({ e, role: "1er" })), ...l.second.map((e) => ({ e, role: "2ᵉ" }))]
                  .sort((a, b) => a.e.date.localeCompare(b.e.date) || a.e.heure_debut.localeCompare(b.e.heure_debut));
                return (
                  <React.Fragment key={l.s.id}>
                    <tr
                      onClick={() => setOuvert(ouvert === l.s.id ? null : l.s.id)}
                      className="border-b border-black/[0.04] cursor-pointer hover:bg-black/[0.02]"
                    >
                      <td className="px-4 py-2.5 text-gray-900">
                        <span className="inline-flex items-center gap-1.5">
                          <ChevronRight className={`h-3.5 w-3.5 text-gray-700 transition ${ouvert === l.s.id ? "rotate-90" : ""}`} />
                          <span className="font-medium">{l.s.nom} {l.s.prenom}</span>
                        </span>
                        {l.chevauchements > 0 && (
                          <span className="ml-2 inline-flex items-center gap-1 text-xs font-semibold text-red-700" title="Créneaux qui se recouvrent dans des salles différentes">
                            <AlertTriangle className="h-3 w-3" /> {l.chevauchements} chevauchement(s)
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-2 rounded-full bg-black/5 overflow-hidden">
                            <div
                              className={`h-full ${total === 0 ? "" : Math.abs(ecart) <= Math.max(1, moyenne * 0.2) ? "bg-emerald-500" : ecart > 0 ? "bg-amber-500" : "bg-sky-500"}`}
                              style={{ width: `${(total / max) * 100}%` }}
                            />
                          </div>
                          <span className="w-8 text-right font-semibold text-gray-900">{total}</span>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right text-gray-800">{l.premier.length}</td>
                      <td className="px-4 py-2.5 text-right text-gray-800">{l.second.length}</td>
                      <td className="px-4 py-2.5 text-right text-gray-800">{l.jours}</td>
                    </tr>
                    {ouvert === l.s.id && (
                      <tr className="border-b border-black/[0.04] bg-black/[0.015]">
                        <td colSpan={5} className="px-4 py-3">
                          {detail.length === 0 ? (
                            <p className="text-xs text-gray-700">Aucun créneau{filtreDate ? " ce jour-là" : ""}.</p>
                          ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 text-xs text-gray-900">
                              {detail.map(({ e, role }) => (
                                <div key={`${e.id}-${role}`} className="flex items-center gap-2 rounded-lg bg-white border border-black/5 px-2.5 py-1.5">
                                  <span className="capitalize w-24 shrink-0 text-gray-800">{fmtJour(e.date)}</span>
                                  <span className="font-mono">{e.heure_debut.slice(0, 5)}</span>
                                  <span className="font-medium truncate">{e.matiere}</span>
                                  <span className="ml-auto text-gray-700 truncate">{e.salle_intitule ?? "sans salle"} · {role}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
          <p className="px-4 py-2 text-xs text-gray-700 border-t border-black/5">
            Barre verte : proche de la moyenne · orange : au-dessus · bleue : en dessous. Cliquez sur un nom pour voir ses créneaux.
          </p>
        </div>
      )}
    </div>
  );
}

export function SurveillantsSection() {
  const toast = useToast();
  const confirm = useConfirm();
  const [plannings, setPlannings] = useState<Planning[]>([]);
  const [selectedPlanningId, setSelectedPlanningId] = useState<number | null>(null);
  const [surveillants, setSurvaillants] = useState<Surveillant[]>([]);
  const [loading, setLoading] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [credentials, setCredentials] = useState<IdentifiantsGeneres | null>(null);
  const [filterActif, setFilterActif] = useFiltre<"tous" | "actif" | "inactif">("surveillants:actif", "tous");
  const [survRecherche] = useState(() => intentions.surveillant);
  useEffect(() => { if (survRecherche) intentions.surveillant = null; }, [survRecherche]);
  const [search, setSearch] = useFiltre("surveillants:recherche", survRecherche?.nom ?? "", undefined, !!survRecherche);
  const [view, setView] = useFiltre<"annuaire" | "affectation" | "charge">("surveillants:vue", "annuaire");

  useEffect(() => {
    get<Planning[]>("plannings/").then((ps) => {
      setPlannings(ps);
      if (ps.length > 0) setSelectedPlanningId((cur) => cur ?? planningMemorise(ps) ?? ps[0].id);
    }).catch(() => {});
  }, []);
  useEffect(() => memoriserPlanning(selectedPlanningId), [selectedPlanningId]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const url = selectedPlanningId
        ? `surveillants/?planning_id=${selectedPlanningId}`
        : `surveillants/`;
      setSurvaillants(await get<Surveillant[]>(url));
    } finally {
      setLoading(false);
    }
  }, [selectedPlanningId]);

  useEffect(() => { load(); }, [load]);

  const handleToggleActif = async (s: Surveillant) => {
    try {
      const updated = await patch<Surveillant>(`surveillants/${s.id}/actif`, { actif: !s.actif });
      toast.success(updated.actif ? "Surveillant activé" : "Surveillant désactivé");
      setSurvaillants((prev) => prev.map((x) => (x.id === updated.id ? { ...x, actif: updated.actif } : x)));
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : String(e)); }
  };

  const handleTogglePlanning = async (s: Surveillant) => {
    if (!selectedPlanningId) return;
    const newActif = s.actif_planning === true ? false : true;
    try {
      const updated = await patch<Surveillant>(
        `surveillants/${s.id}/plannings/${selectedPlanningId}`,
        { actif: newActif }
      );
      toast.success(newActif ? "Associé au planning" : "Dissocié du planning");
      setSurvaillants((prev) => prev.map((x) => (x.id === s.id ? { ...x, actif_planning: updated.actif_planning } : x)));
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : String(e)); }
  };

  const handleDelete = async (s: Surveillant) => {
    if (!await confirm(`Supprimer ${s.prenom} ${s.nom} ?`, { confirmLabel: "Supprimer", danger: true })) return;
    try {
      await del(`surveillants/${s.id}`);
      toast.success("Surveillant supprimé");
      load();
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : String(e)); }
  };

  const [selection, setSelection] = useState<Set<number>>(new Set());
  const basculerSelection = (id: number) => setSelection((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const supprimerSelection = async () => {
    const ids = surveillants.filter((s) => selection.has(s.id)).map((s) => s.id);
    if (ids.length === 0) return;
    if (!await confirm(
      `Supprimer définitivement ${ids.length} surveillant${ids.length > 1 ? "s" : ""} ? Ils seront retirés de tous les plannings.`,
      { confirmLabel: "Supprimer", danger: true }
    )) return;
    try {
      const res = await post<{ deleted: number }>("surveillants/supprimer-selection", { ids });
      toast.success(`${res.deleted} surveillant${res.deleted > 1 ? "s" : ""} supprimé${res.deleted > 1 ? "s" : ""}`);
      setSelection(new Set());
      load();
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : String(e)); }
  };

  const handleSendCredentials = async (s: Surveillant) => {
    if (!await confirm(
      `Générer un nouveau mot de passe provisoire pour ${s.prenom} ${s.nom} et le lui envoyer par email ? Son mot de passe actuel ne fonctionnera plus.`,
      { confirmLabel: "Générer et envoyer", danger: true }
    )) return;
    try {
      const res = await post<Surveillant & IdentifiantsGeneres>(`surveillants/${s.id}/envoyer-identifiants`, {});
      setCredentials(res);
      if (res.email_sent) toast.success("Identifiants envoyés par email");
      else toast.info("Nouveau mot de passe généré (email non envoyé)");
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : String(e)); }
  };

  const filtered = surveillants.filter((s) => {
    if (filterActif === "actif" && !s.actif) return false;
    if (filterActif === "inactif" && s.actif) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      if (!contientMots(`${s.nom} ${s.prenom} ${s.email}`, q)) return false;
    }
    return true;
  });
  const nbSelection = filtered.filter((s) => selection.has(s.id)).length;
  const toutSelectionne = filtered.length > 0 && nbSelection === filtered.length;
  const basculerTout = () => setSelection((prev) => {
    const next = new Set(prev);
    if (toutSelectionne) filtered.forEach((s) => next.delete(s.id));
    else filtered.forEach((s) => next.add(s.id));
    return next;
  });

  return (
    <div className="max-w-5xl mx-auto space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <Shield className="h-5 w-5 text-[#C62828]" />
          <div>
            <h2 className="text-xl font-semibold">Surveillants</h2>
            <p className="text-sm text-gray-700">Annuaire, comptes et charge des surveillants — l&apos;affectation se fait dans Salles &amp; surveillants</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <select
            className="border rounded-lg px-3 py-2 text-sm"
            value={selectedPlanningId ?? ""}
            onChange={(e) => setSelectedPlanningId(e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">Tous les plannings</option>
            {plannings.map((p) => <option key={p.id} value={p.id}>{p.nom}</option>)}
          </select>
          {view === "annuaire" && (
            <>
              <BoutonsExport
                disabled={filtered.length === 0}
                donnees={() => {
                  const nomPlanning = plannings.find((p) => p.id === selectedPlanningId)?.nom;
                  return {
                    nom: `surveillants${nomPlanning ? `_${nomPlanning.replace(/\s+/g, "_")}` : ""}`,
                    titre: "Annuaire des surveillants",
                    sousTitre: `${nomPlanning ?? "Tous les plannings"} · ${filtered.length} surveillant(s)`,
                    entetes: ["Nom", "Prénom", "Email", "Statut global", ...(selectedPlanningId ? [`Planning ${nomPlanning ?? ""}`.trim()] : [])],
                    lignes: filtered.map((s) => [
                      s.nom, s.prenom, s.email, s.actif ? "Actif" : "Inactif",
                      ...(selectedPlanningId ? [s.actif_planning == null ? "Non associé" : s.actif_planning ? "Actif" : "Inactif"] : []),
                    ]),
                  };
                }}
              />
              <Btn label="Importer" icon={Upload} variant="ghost" onClick={() => setShowImport(true)} />
              <Btn label="Nouveau surveillant" icon={Plus} onClick={() => setShowCreate(true)} />
            </>
          )}
        </div>
      </div>

      {/* Onglets */}
      {selectedPlanningId && (
        <div className="flex rounded-xl border overflow-hidden w-fit text-xs font-medium">
          {(["annuaire", "affectation", "charge"] as const).map((v) => (
            <button key={v} onClick={() => setView(v)}
              className={`px-4 py-2 transition ${view === v ? "bg-black text-white" : "bg-white text-gray-800 hover:bg-black/5"}`}
            >
              {v === "annuaire" ? "Annuaire" : v === "affectation" ? "Affectation" : "Charge par surveillant"}
            </button>
          ))}
        </div>
      )}

      {/* ── Vue Annuaire ── */}
      {view === "annuaire" && (
        <>
          {selectedPlanningId && (
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex rounded-lg border overflow-hidden text-xs">
                {(["tous", "actif", "inactif"] as const).map((f) => (
                  <button key={f} onClick={() => setFilterActif(f)}
                    className={`px-3 py-1.5 transition ${filterActif === f ? "bg-black text-white" : "bg-white text-gray-800 hover:bg-black/5"}`}
                  >
                    {f === "tous" ? "Tous" : f === "actif" ? "Actifs" : "Inactifs"}
                  </button>
                ))}
              </div>
              <input
                type="text"
                placeholder="Rechercher…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#C62828]/30 w-52"
              />
            </div>
          )}

          {loading ? (
            <div className="p-8 text-center"><Spinner /></div>
          ) : filtered.length === 0 ? (
            <Empty message="Aucun surveillant" sub="Créez le premier surveillant dans le pool global." />
          ) : (
            <>
            {nbSelection > 0 && (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5">
                <span className="text-sm font-medium text-gray-900">{nbSelection} sélectionné{nbSelection > 1 ? "s" : ""}</span>
                <Btn label="Supprimer la sélection" icon={Trash2} onClick={supprimerSelection} small variant="danger" />
                <button onClick={() => setSelection(new Set())} className="text-xs text-gray-800 underline hover:text-gray-900">Désélectionner</button>
              </div>
            )}
            <div className="rounded-xl border bg-white shadow-sm overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-[#F5F5F5] border-b">
                    <th className="pl-5 pr-1 py-3 w-8">
                      <input type="checkbox" checked={toutSelectionne} onChange={basculerTout} aria-label="Tout sélectionner" className="accent-[#C62828] cursor-pointer" />
                    </th>
                    <th className="text-left px-5 py-3 text-xs font-semibold text-gray-800 tracking-wide">Nom</th>
                    <th className="text-left px-5 py-3 text-xs font-semibold text-gray-800 tracking-wide">Email</th>
                    <th className="text-left px-5 py-3 text-xs font-semibold text-gray-800 tracking-wide">Statut global</th>
                    {selectedPlanningId && (
                      <th className="text-left px-5 py-3 text-xs font-semibold text-gray-800 tracking-wide">Ce planning</th>
                    )}
                    <th className="px-5 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((s) => (
                    <tr key={s.id} className={`border-t border-black/5 transition ${selection.has(s.id) ? "bg-red-50/60" : "hover:bg-black/[0.012]"}`}>
                      <td className="pl-5 pr-1 py-3">
                        <input type="checkbox" checked={selection.has(s.id)} onChange={() => basculerSelection(s.id)} aria-label={`Sélectionner ${s.prenom} ${s.nom}`} className="accent-[#C62828] cursor-pointer" />
                      </td>
                      <td className="px-5 py-3">
                        <p className="font-medium">{s.prenom} {s.nom}</p>
                      </td>
                      <td className="px-5 py-3 text-gray-800 text-xs font-mono">{s.email}</td>
                      <td className="px-5 py-3">
                        <button
                          onClick={() => handleToggleActif(s)}
                          className={`text-xs px-2.5 py-1 rounded-full font-semibold transition ${
                            s.actif ? "bg-green-100 text-green-700 hover:bg-green-200" : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                          }`}
                        >
                          {s.actif ? "Actif" : "Inactif"}
                        </button>
                      </td>
                      {selectedPlanningId && (
                        <td className="px-5 py-3">
                          <button
                            onClick={() => handleTogglePlanning(s)}
                            title={
                              s.actif_planning === true ? "Actif pour ce planning — cliquer pour désactiver"
                              : s.actif_planning === false ? "Inactif pour ce planning — cliquer pour activer"
                              : "Non associé — cliquer pour associer"
                            }
                            className="flex items-center gap-1.5 text-xs hover:opacity-80 transition"
                          >
                            <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                              s.actif_planning === true ? "bg-green-500"
                              : s.actif_planning === false ? "bg-amber-400"
                              : "bg-gray-300"
                            }`} />
                            <span className="text-gray-700">
                              {s.actif_planning === true ? "Actif"
                              : s.actif_planning === false ? "Inactif"
                              : "Non associé"}
                            </span>
                          </button>
                        </td>
                      )}
                      <td className="px-5 py-3">
                        <div className="flex items-center justify-end gap-1">
                          <Btn label="Identifiants" icon={Key} onClick={() => handleSendCredentials(s)} small variant="ghost" />
                          <Btn label="Supprimer" icon={Trash2} onClick={() => handleDelete(s)} small variant="danger" />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>
          )}
        </>
      )}

      {/* ── Charge par surveillant ── */}
      {view === "affectation" && selectedPlanningId && (
        <AffectationSurveillants planningId={selectedPlanningId} surveillants={surveillants} />
      )}

      {view === "charge" && selectedPlanningId && (
        <ChargeSurveillants planningId={selectedPlanningId} surveillants={surveillants} />
      )}

      {/* Modal création */}
      <Modal open={showCreate} onClose={() => setShowCreate(false)} title="Nouveau surveillant">
        <CreateSurveillantForm
          planningId={selectedPlanningId!}
          onSuccess={(res) => {
            setShowCreate(false);
            toast.success("Surveillant créé");
            setCredentials(res);
            load();
          }}
        />
      </Modal>

      {/* Modal identifiants */}
      {credentials && (
        <CredentialsModal
          {...credentials}
          onClose={() => setCredentials(null)}
        />
      )}

      <ImportExcelModal
        open={showImport}
        onClose={() => setShowImport(false)}
        title="Importer des surveillants"
        libelle="surveillant"
        templateUrl="/api/backend/surveillants/import/template"
        uploadUrl={`/api/backend/surveillants/import${selectedPlanningId ? `?planning_id=${selectedPlanningId}` : ""}`}
        onSuccess={load}
        resultRenderer={(r) => (r.surveillants?.length > 0 || r.deja_presents?.length > 0) && (
          <div className="mt-3 max-h-48 overflow-y-auto space-y-2">
            {r.surveillants?.length > 0 && (
              <div>
                <p className="text-xs font-medium text-green-800 mb-1">Surveillants créés :</p>
                <ul className="text-xs text-gray-900 space-y-0.5">
                  {r.surveillants.map((x: { id: number; prenom: string; nom: string; email: string }) => (
                    <li key={x.id}>{x.prenom} {x.nom} — {x.email}</li>
                  ))}
                </ul>
              </div>
            )}
            {r.deja_presents?.length > 0 && (
              <div>
                <p className="text-xs font-medium text-gray-900 mb-1">Déjà enregistrés dans la base, tous plannings confondus (non recréés{selectedPlanningId ? ", associés à ce planning" : ""}) :</p>
                <ul className="text-xs text-gray-900 space-y-0.5">
                  {r.deja_presents.map((x: { id: number; prenom: string; nom: string; email: string }) => (
                    <li key={x.id}>{x.prenom} {x.nom} — {x.email}</li>
                  ))}
                </ul>
              </div>
            )}
            {r.emails_programmes > 0 && (
              <p className="text-xs text-gray-900">
                Les identifiants sont envoyés par email à {r.emails_programmes} surveillant{r.emails_programmes > 1 ? "s" : ""}.
              </p>
            )}
          </div>
        )}
      />
    </div>
  );
}

function CreateSurveillantForm({
  planningId,
  onSuccess,
}: {
  planningId: number | null;
  onSuccess: (res: Surveillant & IdentifiantsGeneres) => void;
}) {
  const [form, setForm] = useState({ nom: "", prenom: "", email: "" });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async () => {
    if (!form.nom.trim() || !form.prenom.trim() || !form.email.trim()) {
      setError("Tous les champs sont obligatoires");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await post<Surveillant & IdentifiantsGeneres>("surveillants/", { ...form });
      // Si un planning est sélectionné, on l'associe automatiquement
      if (planningId) {
        await patch(`surveillants/${res.id}/plannings/${planningId}`, { actif: true });
      }
      onSuccess(res);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <Field label="Prénom">
        <Input value={form.prenom} onChange={(e) => set("prenom", e.target.value)} placeholder="Prénom" />
      </Field>
      <Field label="NOM">
        <Input value={form.nom} onChange={(e) => set("nom", e.target.value)} placeholder="NOM" />
      </Field>
      <Field label="Email">
        <Input type="email" value={form.email} onChange={(e) => set("email", e.target.value)} placeholder="prenom.nom@exemple.fr" />
      </Field>
      <ErrorMsg msg={error} />
      <Btn
        label={loading ? "Création…" : "Créer et générer identifiants"}
        icon={loading ? undefined : Key}
        onClick={submit}
        disabled={loading || !form.nom || !form.prenom || !form.email}
      />
    </div>
  );
}
