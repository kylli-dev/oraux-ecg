"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { useToast, useConfirm } from "../Toast";
import { dateApplication, resumeGabarits } from "../gabaritsAppliques";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Plus,
  Trash2,
  Loader2,
  RefreshCw,
  Wand2,
  Download,
  Edit2,
  FileText,
  GraduationCap,
  Eye,
  Maximize2,
  Minimize2,
} from "lucide-react";

// « DUPONT M. » : nom + initiale du prénom (Vue créneaux, cellules étroites)
const nomCourt = (nom?: string | null, prenom?: string | null) =>
  nom ? `${nom}${prenom ? " " + prenom[0] + "." : ""}` : "";

// Nom du candidat cliquable : ouvre sa fiche (Candidats > Liste), comme les liens
// examinateur / surveillant / planche ouvrent leur écran d'affectation
function LienCandidat({ planningId, candidatId, nomComplet, className = "", children }: {
  planningId: number;
  candidatId: number | null | undefined;
  nomComplet: string;
  className?: string;
  children: React.ReactNode;
}) {
  const ouvrirFiche = React.useContext(NavFicheCandidatContext);
  if (candidatId == null) return <span className={className}>{children}</span>;
  return (
    <button
      type="button"
      onClick={(ev) => { ev.stopPropagation(); ouvrirFiche(planningId, candidatId); }}
      title={`${nomComplet} : ouvrir la fiche du candidat`}
      className={`underline decoration-dotted underline-offset-2 hover:opacity-80 text-left ${className}`}
    >
      {children}
    </button>
  );
}
import {
  ApplyForm,
  EXIGENCES_PUBLICATION,
  ExigencePublication,
  NavFicheCandidatContext,
  BandeauTripletsSansNumero,
  Btn,
  DayViewData,
  DemiJournee,
  EPREUVE_STATUT_LABEL,
  Empty,
  Epreuve,
  EpreuveFlat,
  ErrorMsg,
  Field,
  Input,
  JourneeType,
  LiensManques,
  LigneManque,
  Modal,
  NavAffectationContext,
  PastilleCodePlanche,
  Planning,
  RED,
  Select,
  Spinner,
  StatutBadge,
  TripletDisponible,
  addDays,
  couleurPlancheAuto,
  del,
  formatDate,
  formatDateCourte,
  get,
  heurePrepa,
  hm,
  manquesPublication,
  post,
  put,
  statutEpreuveCls,
  useFiltre,
} from "./commun";

// Téléchargement CSV (séparateur « ; » + BOM : s'ouvre directement dans Excel en français)
function telechargerCsv(nomFichier: string, entetes: string[], lignes: (string | number | null | undefined)[][]) {
  const cell = (v: string | number | null | undefined) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const contenu = [entetes, ...lignes].map((l) => l.map(cell).join(";")).join("\r\n");
  const blob = new Blob(["﻿" + contenu], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = nomFichier;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Nom de fichier sans caractères problématiques (accents conservés)
function slugFichier(s: string): string {
  return s.trim().replace(/[\\/:*?"<>|\s]+/g, "_");
}

// ── Section : Plannings ────────────────────────────────────────────────────────
export function PlanningsSection({
  onSelect,
}: {
  onSelect: (p: Planning) => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [plannings, setPlannings] = useState<Planning[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editPlanning, setEditPlanning] = useState<Planning | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setPlannings(await get<Planning[]>("plannings/"));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleDelete = async (id: number) => {
    if (!await confirm("Supprimer ce planning et toutes ses données ?", { confirmLabel: "Supprimer", danger: true })) return;
    try {
      await del(`plannings/${id}`);
      toast.success("Planning supprimé");
      load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  const handleExport = (id: number) => {
    const a = document.createElement("a");
    a.href = `/api/backend/plannings/${id}/export`;
    a.download = `planning_${id}.xlsx`;
    a.click();
  };

  const TRANSITIONS: Record<string, { label: string; next: string; color: string }[]> = {
    BROUILLON: [{ label: "Ouvrir", next: "OUVERT", color: "bg-green-600 text-white hover:bg-green-700" }],
    OUVERT:    [
      { label: "Fermer", next: "CLOS", color: "bg-gray-600 text-white hover:bg-gray-700" },
      { label: "Repasser en brouillon", next: "BROUILLON", color: "bg-yellow-500 text-white hover:bg-yellow-600" },
    ],
    CLOS:      [{ label: "Rouvrir", next: "OUVERT", color: "bg-green-600 text-white hover:bg-green-700" }],
  };

  const handleStatut = async (id: number, statut: string) => {
    try {
      await post(`plannings/${id}/statut`, { statut });
      const label = statut === "OUVERT" ? "Planning ouvert" : statut === "CLOS" ? "Planning fermé" : "Statut mis à jour";
      toast.success(label);
      load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="max-w-5xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h2 className="text-xl font-semibold">Plannings</h2>
          <p className="text-sm text-gray-700 mt-0.5">
            Gérez vos sessions d&apos;oraux
          </p>
        </div>
        <Btn
          label="Créer un planning"
          icon={Plus}
          onClick={() => setShowCreate(true)}
        />
      </div>

      {loading ? (
        <div className="flex justify-center py-16 text-gray-700">
          <Spinner />
        </div>
      ) : error ? (
        <ErrorMsg msg={error} />
      ) : plannings.length === 0 ? (
        <Empty
          message="Aucun planning"
          sub="Créez votre premier planning pour commencer."
        />
      ) : (
        <div className="rounded-xl border bg-white shadow-sm overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-[#F5F5F5] text-left">
                {["Nom", "Période", "Statut", "Actions"].map((h) => (
                  <th
                    key={h}
                    className="px-5 py-3.5 text-xs font-semibold text-gray-800 tracking-wide"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {plannings.map((p) => (
                <tr
                  key={p.id}
                  className="border-t border-black/5 hover:bg-black/[0.012] transition"
                >
                  <td className="px-5 py-3.5 font-medium">{p.nom}</td>
                  <td className="px-5 py-3.5 text-gray-800 text-xs whitespace-nowrap">
                    {formatDateCourte(p.date_debut)} &rarr; {formatDateCourte(p.date_fin)}
                  </td>
                  <td className="px-5 py-3.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <StatutBadge statut={p.statut} />
                      {(TRANSITIONS[p.statut] ?? []).map((t) => (
                        <button
                          key={t.next}
                          onClick={() => handleStatut(p.id, t.next)}
                          className={`text-[11px] font-semibold px-2.5 py-1 rounded-lg transition ${t.color}`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                    {p.statut !== "CLOS" && p.date_fermeture_auto && (
                      <p className="text-[11px] text-gray-700 mt-1 whitespace-nowrap">
                        Fermeture auto. le {formatDateCourte(p.date_fermeture_auto)}
                      </p>
                    )}
                    {p.exigence_publication && p.exigence_publication !== "COMPLETE" && (
                      <p
                        className="text-[11px] font-semibold text-amber-800 mt-1 whitespace-nowrap"
                        title={EXIGENCES_PUBLICATION[p.exigence_publication].aide}
                      >
                        Ouverture anticipée : {p.exigence_publication === "SALLE" ? "salle seule exigée" : "aucune affectation exigée"}
                      </p>
                    )}
                  </td>
                  <td className="px-5 py-3.5">
                    {/* Aligné à gauche : le titre « Actions » est au-dessus du bouton « Voir » */}
                    <div className="flex items-center gap-2 whitespace-nowrap">
                      <div className="flex items-center gap-0.5 rounded-lg border border-black/10 p-0.5">
                        <Btn
                          label="Voir"
                          onClick={() => onSelect(p)}
                          small
                          variant="ghost"
                          icon={CalendarDays}
                        />
                        <Btn
                          label="Modifier"
                          onClick={() => setEditPlanning(p)}
                          small
                          variant="ghost"
                          icon={Edit2}
                        />
                        <Btn
                          label="Export"
                          onClick={() => handleExport(p.id)}
                          small
                          variant="ghost"
                          icon={Download}
                        />
                      </div>
                      <Btn
                        label="Supprimer"
                        onClick={() => handleDelete(p.id)}
                        small
                        variant="danger"
                        icon={Trash2}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        title="Créer un planning"
      >
        <CreatePlanningForm
          onSuccess={() => {
            setShowCreate(false);
            toast.success("Planning créé");
            load();
          }}
        />
      </Modal>

      <Modal
        open={!!editPlanning}
        onClose={() => setEditPlanning(null)}
        title="Modifier le planning"
      >
        {editPlanning && (
          <EditPlanningForm
            planning={editPlanning}
            onSuccess={() => {
              setEditPlanning(null);
              toast.success("Planning modifié");
              load();
            }}
          />
        )}
      </Modal>

    </div>
  );
}

function EditPlanningForm({
  planning,
  onSuccess,
}: {
  planning: Planning;
  onSuccess: () => void;
}) {
  const [form, setForm] = useState({
    nom: planning.nom,
    date_debut: planning.date_debut,
    date_fin: planning.date_fin,
    date_ouverture_inscriptions: (planning.date_ouverture_inscriptions ?? "").slice(0, 16),
    date_fermeture_inscriptions: (planning.date_fermeture_inscriptions ?? "").slice(0, 16),
    statut: planning.statut,
    heure_previs: planning.heure_previs ?? "16:00",
    envoyer_convocations: planning.envoyer_convocations ?? true,
    interdire_modification_candidat: planning.interdire_modification_candidat ?? false,
    interdire_changement_creneau: planning.interdire_changement_creneau ?? false,
    // Saisie texte : "" = pas de fermeture automatique
    delai_fermeture_jours: planning.delai_fermeture_jours != null ? String(planning.delai_fermeture_jours) : "",
    exigence_publication: (planning.exigence_publication ?? "COMPLETE") as ExigencePublication,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const setF = (k: string, v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));
  const { delai, delaiValide } = lireDelai(form.delai_fermeture_jours);

  const submit = async () => {
    setLoading(true);
    setError("");
    try {
      await put(`plannings/${planning.id}`, { ...form, delai_fermeture_jours: delai });
      onSuccess();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <Field label="Nom du planning">
        <Input value={form.nom} onChange={(e) => setF("nom", e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date de début">
          <Input type="date" value={form.date_debut} onChange={(e) => setF("date_debut", e.target.value)} />
        </Field>
        <Field label="Date de fin">
          <Input type="date" value={form.date_fin} onChange={(e) => setF("date_fin", e.target.value)} />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Ouverture inscriptions">
          <Input type="datetime-local" value={form.date_ouverture_inscriptions} onChange={(e) => setF("date_ouverture_inscriptions", e.target.value)} />
        </Field>
        <Field label="Fermeture inscriptions">
          <Input type="datetime-local" value={form.date_fermeture_inscriptions} onChange={(e) => setF("date_fermeture_inscriptions", e.target.value)} />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Statut">
          <Select value={form.statut} onChange={(e) => setF("statut", e.target.value)}>
            <option value="BROUILLON">BROUILLON</option>
            <option value="OUVERT">OUVERT</option>
            <option value="CLOS">CLOS</option>
          </Select>
        </Field>
        <Field label="Heure de préavis">
          <Input type="time" value={form.heure_previs} onChange={(e) => setF("heure_previs", e.target.value)} />
        </Field>
      </div>
      <ChampsReglagesPlanning valeurs={form} dateFin={form.date_fin} onChange={setF} />
      <ErrorMsg msg={error} />
      <Btn
        label={loading ? "Enregistrement…" : "Enregistrer"}
        onClick={submit}
        disabled={loading || !form.nom || !delaiValide}
      />
    </div>
  );
}

// ── Réglages communs aux fenêtres « Créer » et « Modifier le planning » ──
// (fermeture automatique, ouverture des créneaux aux candidats, paramètres) : un seul
// composant pour que les deux fenêtres proposent toujours les mêmes options.
type ReglagesPlanning = {
  delai_fermeture_jours: string; // saisie texte : "" = pas de fermeture automatique
  exigence_publication: ExigencePublication;
  envoyer_convocations: boolean;
  interdire_modification_candidat: boolean;
  interdire_changement_creneau: boolean;
};

const REGLAGES_PAR_DEFAUT: ReglagesPlanning & { heure_previs: string } = {
  heure_previs: "16:00",
  delai_fermeture_jours: "",
  exigence_publication: "COMPLETE",
  envoyer_convocations: true,
  interdire_modification_candidat: false,
  interdire_changement_creneau: false,
};

function lireDelai(saisie: string) {
  const delai = saisie.trim() === "" ? null : Number(saisie);
  const delaiValide = delai === null || (Number.isInteger(delai) && delai >= 1 && delai <= 365);
  return { delai, delaiValide };
}

function ChampsReglagesPlanning({ valeurs, dateFin, onChange }: {
  valeurs: ReglagesPlanning;
  dateFin: string;
  onChange: (k: string, v: string | boolean) => void;
}) {
  // Date de fermeture automatique = date de fin + délai (aperçu sous le champ)
  const { delai, delaiValide } = lireDelai(valeurs.delai_fermeture_jours);
  let dateFermeture: string | null = null;
  if (delai !== null && delaiValide && dateFin) {
    const d = new Date(dateFin + "T12:00:00");
    d.setDate(d.getDate() + delai);
    dateFermeture = d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  }
  return (
    <>
      <Field label="Fermeture automatique (jours après la fin)">
        <Input
          type="number"
          min={1}
          max={365}
          step={1}
          placeholder="Vide = pas de fermeture automatique"
          value={valeurs.delai_fermeture_jours}
          onChange={(e) => onChange("delai_fermeture_jours", e.target.value)}
        />
        <p className={`text-xs mt-1.5 ${delaiValide ? "text-gray-700" : "text-red-700 font-medium"}`}>
          {!delaiValide
            ? "Indiquez un nombre entier de jours entre 1 et 365, ou laissez vide."
            : dateFermeture
              ? <>Le planning passera automatiquement en <strong>CLOS</strong> le <strong className="capitalize">{dateFermeture}</strong>. Les candidats ne verront plus que leur créneau acquis et leurs notes.</>
              : delai !== null
                ? "Indiquez la date de fin pour voir la date de fermeture."
                : "Aucune fermeture automatique : le planning reste ouvert jusqu'à ce que vous le fermiez."}
        </p>
      </Field>
      <Field label="Ouverture des créneaux aux candidats">
        <Select
          value={valeurs.exigence_publication}
          onChange={(e) => onChange("exigence_publication", e.target.value)}
        >
          {(Object.keys(EXIGENCES_PUBLICATION) as ExigencePublication[]).map((k) => (
            <option key={k} value={k}>{EXIGENCES_PUBLICATION[k].label}</option>
          ))}
        </Select>
        <p className={`text-xs mt-1.5 ${valeurs.exigence_publication === "COMPLETE" ? "text-gray-700" : "text-amber-800 font-medium"}`}>
          {EXIGENCES_PUBLICATION[valeurs.exigence_publication].aide}
          {valeurs.exigence_publication !== "COMPLETE" && " Option de test : revenez à « Après affectation complète » à tout moment (les inscriptions déjà faites restent en place)."}
        </p>
      </Field>
      <div className="space-y-2 rounded-xl border border-black/8 bg-gray-50/60 px-4 py-3">
        <p className="text-[11px] font-semibold text-gray-700 uppercase tracking-wide mb-1">Paramètres</p>
        {([
          { key: "envoyer_convocations", label: "Envoyer les convocations aux candidats" },
          { key: "interdire_modification_candidat", label: "Interdire la modification par le candidat" },
          { key: "interdire_changement_creneau", label: "Interdire le changement de créneau" },
        ] as { key: keyof ReglagesPlanning; label: string }[]).map(({ key, label }) => (
          <label key={key} className="flex items-center gap-2.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={valeurs[key] as boolean}
              onChange={(e) => onChange(key, e.target.checked)}
              className="w-4 h-4 rounded border-black/20 accent-black"
            />
            <span className="text-sm text-gray-900">{label}</span>
          </label>
        ))}
      </div>
    </>
  );
}

function CreatePlanningForm({ onSuccess }: { onSuccess: () => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({
    nom: "",
    date_debut: today,
    date_fin: "",
    date_ouverture_inscriptions: "",
    date_fermeture_inscriptions: "",
    statut: "BROUILLON",
    ...REGLAGES_PAR_DEFAUT,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const set = (k: string, v: string | boolean) => setForm((f) => ({ ...f, [k]: v }));
  const { delai, delaiValide } = lireDelai(form.delai_fermeture_jours);

  const submit = async () => {
    // Inscriptions laissées vides : du début à la fin du planning
    const payload = {
      ...form,
      date_ouverture_inscriptions: form.date_ouverture_inscriptions || `${form.date_debut}T00:00`,
      date_fermeture_inscriptions: form.date_fermeture_inscriptions || `${form.date_fin}T23:59`,
      delai_fermeture_jours: delai,
    };
    setLoading(true);
    setError("");
    try {
      await post("plannings/", payload);
      onSuccess();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <Field label="Nom du planning">
        <Input
          value={form.nom}
          onChange={(e) => set("nom", e.target.value)}
          placeholder="Oraux ECG 2026"
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date de début">
          <Input
            type="date"
            value={form.date_debut}
            onChange={(e) => set("date_debut", e.target.value)}
          />
        </Field>
        <Field label="Date de fin">
          <Input
            type="date"
            value={form.date_fin}
            onChange={(e) => set("date_fin", e.target.value)}
          />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Ouverture inscriptions">
          <Input
            type="datetime-local"
            value={form.date_ouverture_inscriptions}
            onChange={(e) => set("date_ouverture_inscriptions", e.target.value)}
          />
        </Field>
        <Field label="Fermeture inscriptions">
          <Input
            type="datetime-local"
            value={form.date_fermeture_inscriptions}
            onChange={(e) =>
              set("date_fermeture_inscriptions", e.target.value)
            }
          />
        </Field>
      </div>
      <p className="-mt-2 text-xs text-gray-700">
        Laissées vides, les inscriptions vont du début à la fin du planning.
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Statut initial">
          <Select
            value={form.statut}
            onChange={(e) => set("statut", e.target.value)}
          >
            <option value="BROUILLON">BROUILLON</option>
            <option value="OUVERT">OUVERT</option>
          </Select>
        </Field>
        <Field label="Heure de préavis">
          <Input type="time" value={form.heure_previs} onChange={(e) => set("heure_previs", e.target.value)} />
        </Field>
      </div>
      <ChampsReglagesPlanning valeurs={form} dateFin={form.date_fin} onChange={set} />
      <ErrorMsg msg={error} />
      <Btn
        label={loading ? "Création…" : "Créer le planning"}
        onClick={submit}
        disabled={loading || !form.nom || !form.date_debut || !form.date_fin || !delaiValide}
      />
    </div>
  );
}

// ── Vue tableau complet du planning ───────────────────────────────────────────
function hmToMin(hm: string): number {
  const [h, m] = hm.split(":").map(Number);
  return h * 60 + m;
}
function minToHm(total: number): string {
  const h = Math.floor(total / 60) % 24;
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function statutBadgeCell(statut: string) {
  if (statut === "LIBRE")
    return <span className="inline-block px-1.5 py-0.5 rounded text-xs font-medium bg-green-100 text-green-700">Libre</span>;
  if (statut === "PRERESERVEE")
    return <span className="inline-block px-1.5 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-700">Prérés.</span>;
  if (statut === "ATTRIBUEE")
    return <span className="inline-block px-1.5 py-0.5 rounded text-xs font-medium bg-blue-100 text-blue-700">Réservé</span>;
  if (statut === "EN_EVALUATION")
    return <span className="inline-block px-1.5 py-0.5 rounded text-xs font-medium bg-purple-100 text-purple-700">En éval.</span>;
  if (statut === "FINALISEE")
    return <span className="inline-block px-1.5 py-0.5 rounded text-xs font-medium bg-gray-200 text-gray-700">Finalisé</span>;
  if (statut === "ABSENT")
    return <span className="inline-block px-1.5 py-0.5 rounded text-xs font-medium bg-orange-100 text-orange-800">Absent</span>;
  if (statut === "CREE")
    return <span className="inline-block px-1.5 py-0.5 rounded text-xs font-medium bg-gray-100 text-gray-800">Créé</span>;
  return <span className="inline-block px-1.5 py-0.5 rounded text-xs bg-gray-100 text-gray-700">{statut}</span>;
}

// Cumul des statuts d'une ligne (toutes matières) : [statut, nombre], du plus avancé au
// plus en amont ; les épreuves annulées ne comptent pas
const ORDRE_STATUTS = ["FINALISEE", "EN_EVALUATION", "ATTRIBUEE", "ABSENT", "PRERESERVEE", "LIBRE", "CREE"];
function cumulStatuts(byMat: Record<string, EpreuveFlat[]>): [string, number][] {
  const n = new Map<string, number>();
  for (const e of Object.values(byMat).flat()) {
    if (e.statut === "ANNULEE") continue;
    n.set(e.statut, (n.get(e.statut) ?? 0) + 1);
  }
  const rang = (st: string) => { const i = ORDRE_STATUTS.indexOf(st); return i < 0 ? ORDRE_STATUTS.length : i; };
  return [...n.entries()].sort((a, b) => rang(a[0]) - rang(b[0]));
}

function rowStatut(byMat: Record<string, EpreuveFlat[]>): string {
  const all = Object.values(byMat).flat();
  if (all.length === 0) return "CREE";
  const statuts = new Set(all.map((e) => e.statut));
  if (statuts.has("ATTRIBUEE") || statuts.has("FINALISEE") || statuts.has("EN_EVALUATION")) return "ATTRIBUEE";
  if (statuts.has("LIBRE")) return "LIBRE";
  if (statuts.has("PRERESERVEE")) return "PRERESERVEE";
  return all[0].statut;
}

// Plein écran d'une vue : toute la page passe en plein écran du navigateur (API Fullscreen,
// si disponible) et la vue devient un calque qui couvre la fenêtre. Le calque (z-[45]) passe
// au-dessus du menu (z-40) mais sous les fenêtres modales, confirmations et messages (z-50 et
// plus), qui restent donc visibles. Échap ou le bouton pour sortir.
const CALQUE_PLEIN_ECRAN = "fixed inset-0 z-[45] bg-gray-50 p-4";
function usePleinEcran() {
  const [pleinEcran, setPleinEcran] = useState(false);
  const entrer = useCallback(() => {
    setPleinEcran(true);
    try {
      Promise.resolve(document.documentElement.requestFullscreen?.()).catch(() => { /* calque seul */ });
    } catch { /* calque seul */ }
  }, []);
  const quitter = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    setPleinEcran(false);
  }, []);
  useEffect(() => {
    if (!pleinEcran) return;
    const surChangement = () => { if (!document.fullscreenElement) setPleinEcran(false); };
    // Échap ferme d'abord une fenêtre ouverte : on ne sort du plein écran que sans fenêtre
    const surTouche = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector('[role="dialog"]')) quitter();
    };
    document.addEventListener("fullscreenchange", surChangement);
    document.addEventListener("keydown", surTouche);
    return () => {
      document.removeEventListener("fullscreenchange", surChangement);
      document.removeEventListener("keydown", surTouche);
    };
  }, [pleinEcran, quitter]);
  return { pleinEcran, entrer, quitter };
}

function BoutonPleinEcran({ pleinEcran, entrer, quitter }: ReturnType<typeof usePleinEcran>) {
  return (
    <Btn
      label={pleinEcran ? "Quitter le plein écran" : "Plein écran"}
      icon={pleinEcran ? Minimize2 : Maximize2}
      small
      variant="ghost"
      onClick={pleinEcran ? quitter : entrer}
    />
  );
}

function PlanningTableauView({ planningId, planning }: { planningId: number; planning: Planning }) {
  // Réglage « Ouverture des créneaux aux candidats » : ce qui rend un créneau libre invisible
  const exigence = planning.exigence_publication ?? "COMPLETE";
  // Plein écran : filtres + tableau
  const plein = usePleinEcran();
  const pleinEcran = plein.pleinEcran;
  const toast = useToast();
  const confirm = useConfirm();
  const [epreuves, setEpreuves] = useState<EpreuveFlat[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterDate, setFilterDate] = useFiltre<string>("tableau:date", "", planningId);
  const [filterStatut, setFilterStatut] = useFiltre<string>("tableau:statut", "", planningId);
  // "" = tous, "__sans" = épreuves sans numéro de matrice, sinon « T5 »
  const [filterTriplet, setFilterTriplet] = useFiltre<string>("tableau:triplet", "", planningId);
  const [selectedDates, setSelectedDates] = useState<Set<string>>(new Set());
  const [deletingDays, setDeletingDays] = useState(false);

  // Cliquer-glisser pour défiler horizontalement (curseur "main") — même logique que
  // SyncedScrollX (seuil de 3px pour ne pas interférer avec un simple clic sur une case à
  // cocher / un menu déroulant), appliquée directement au conteneur existant plutôt qu'un
  // wrapper séparé : ce tableau gère déjà son propre défilement vertical au même endroit.
  const scrollRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef({ active: false, startX: 0, startScrollLeft: 0, moved: 0 });
  const onScrollPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest("select, input, button, option, a")) return;
    if (!scrollRef.current) return;
    drag.current = { active: true, startX: e.clientX, startScrollLeft: scrollRef.current.scrollLeft, moved: 0 };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onScrollPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current.active || !scrollRef.current) return;
    const dx = e.clientX - drag.current.startX;
    drag.current.moved = Math.max(drag.current.moved, Math.abs(dx));
    if (drag.current.moved > 3) setDragging(true);
    scrollRef.current.scrollLeft = drag.current.startScrollLeft - dx;
  };
  const endScrollDrag = () => {
    drag.current.active = false;
    setDragging(false);
  };

  const loadEpreuves = useCallback(() => {
    setLoading(true);
    return get<EpreuveFlat[]>(`plannings/${planningId}/epreuves`)
      .then(setEpreuves)
      .catch(() => setEpreuves([]))
      .finally(() => setLoading(false));
  }, [planningId]);

  useEffect(() => { loadEpreuves(); }, [loadEpreuves]);

  // Suppression d'une ou plusieurs journées déjà affectées (démi-journées + épreuves en
  // cascade côté backend) — avertit explicitement si des candidats sont déjà inscrits sur
  // ces créneaux avant de confirmer, cette inscription (triplet) serait alors incomplète.
  const deleteSelectedDays = async () => {
    if (selectedDates.size === 0) return;
    const concerned = epreuves.filter((e) => selectedDates.has(e.date));
    const avecCandidat = concerned.filter((e) => e.candidat_id != null).length;
    const dateList = Array.from(selectedDates).sort().map((d) => formatDate(d)).join(", ");
    const warning = avecCandidat > 0
      ? ` ⚠ ${avecCandidat} épreuve(s) déjà attribuée(s) à un candidat seront perdues (leur inscription au triplet restera incomplète sur les 2 autres matières).`
      : "";
    const ok = await confirm(
      `Supprimer ${selectedDates.size} journée(s) (${dateList}) — ${concerned.length} épreuve(s) au total ?${warning}`,
      { confirmLabel: "Supprimer", danger: true }
    );
    if (!ok) return;
    setDeletingDays(true);
    try {
      await Promise.all(
        Array.from(selectedDates).map((d) => del(`plannings/${planningId}/day?date=${d}`))
      );
      toast.success(`${selectedDates.size} journée(s) supprimée(s)`);
      setSelectedDates(new Set());
      await loadEpreuves();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Erreur");
    } finally {
      setDeletingDays(false);
    }
  };

  if (loading) return <div className="flex justify-center py-16 text-gray-700"><Spinner /></div>;
  if (epreuves.length === 0)
    return <Empty message="Aucun créneau" sub="Appliquez un gabarit pour générer les créneaux du planning." />;

  // Dates et matières disponibles
  const dates = [...new Set(epreuves.map((e) => e.date))].sort();
  const matieres = [...new Set(epreuves.map((e) => e.matiere))].sort();

  // Filtrage
  const filtered = epreuves
    .filter((e) => !filterDate || e.date === filterDate)
    .filter((e) => !filterStatut || e.statut === filterStatut)
    .filter((e) => !filterTriplet || (filterTriplet === "__sans" ? !e.triplet : e.triplet === filterTriplet));
  const triplets = [...new Set(epreuves.flatMap((e) => (e.triplet ? [e.triplet] : [])))]
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));

  // Construction des lignes : (date, heure_debut) → byMat
  type SlotRow = { date: string; heure_debut: string; heure_fin: string; byMat: Record<string, EpreuveFlat[]> };
  const slotMap = new Map<string, SlotRow>();
  for (const e of filtered) {
    const key = `${e.date}|${e.heure_debut}`;
    if (!slotMap.has(key))
      slotMap.set(key, { date: e.date, heure_debut: e.heure_debut, heure_fin: e.heure_fin, byMat: {} });
    const row = slotMap.get(key)!;
    if (!row.byMat[e.matiere]) row.byMat[e.matiere] = [];
    row.byMat[e.matiere].push(e);
  }
  const rows = [...slotMap.values()].sort((a, b) =>
    a.date !== b.date ? a.date.localeCompare(b.date) : a.heure_debut.localeCompare(b.heure_debut)
  );

  // Regroupement par date pour affichage
  const rowsByDate = new Map<string, SlotRow[]>();
  for (const row of rows) {
    if (!rowsByDate.has(row.date)) rowsByDate.set(row.date, []);
    rowsByDate.get(row.date)!.push(row);
  }

  // Calcul de dép. prépa à partir des slots consécutifs
  const slotsByDate = new Map<string, SlotRow[]>();
  for (const row of [...slotMap.values()].sort((a, b) =>
    a.date !== b.date ? a.date.localeCompare(b.date) : a.heure_debut.localeCompare(b.heure_debut)
  )) {
    if (!slotsByDate.has(row.date)) slotsByDate.set(row.date, []);
    slotsByDate.get(row.date)!.push(row);
  }
  const debPrepaMap = new Map<string, string>(); // key → "HH:MM"
  for (const [, dateSlots] of slotsByDate) {
    const gap = dateSlots.length >= 2
      ? hmToMin(dateSlots[1].heure_debut) - hmToMin(dateSlots[0].heure_debut)
      : 0;
    dateSlots.forEach((slot, idx) => {
      const key = `${slot.date}|${slot.heure_debut}`;
      const debExam = hmToMin(slot.heure_debut);
      const prep = idx > 0
        ? hmToMin(dateSlots[idx - 1].heure_debut)
        : gap > 0 ? debExam - gap : debExam;
      debPrepaMap.set(key, minToHm(prep));
    });
  }

  // Export : une ligne par épreuve, dans l'ordre et avec les filtres de l'affichage
  const exporter = () => {
    const nomPers = (nom: string | null, prenom: string | null) => (nom ? `${nom} ${prenom ?? ""}`.trim() : "");
    const lignes = rows.flatMap((row) => {
      const key = `${row.date}|${row.heure_debut}`;
      return matieres.flatMap((m) => (row.byMat[m] ?? []).map((e) => [
        formatDateCourte(row.date), debPrepaMap.get(key) ?? "", row.heure_debut, row.heure_fin, m,
        nomPers(e.candidat_nom, e.candidat_prenom),
        [nomPers(e.examinateur_nom, e.examinateur_prenom), nomPers(e.examinateur2_nom, e.examinateur2_prenom)].filter(Boolean).join(" / "),
        e.salle_preparation_intitule, e.salle_intitule,
        [nomPers(e.surveillant_nom, e.surveillant_prenom), nomPers(e.surveillant2_nom, e.surveillant2_prenom)].filter(Boolean).join(" / "),
        EPREUVE_STATUT_LABEL[e.statut] ?? e.statut,
      ]));
    });
    telechargerCsv(
      `planning_${slugFichier(planning.nom)}_tableau${filterDate ? "_" + formatDateCourte(filterDate) : ""}.csv`,
      ["Date", "Dép. prépa", "Dép. exam", "Fin exam", "Matière", "Candidat", "Examinateur", "Salle préparation", "Salle", "Surveillant", "Statut"],
      lignes,
    );
  };

  // Bilan d'attribution (tout le planning, hors filtres) — pour vérifier d'un coup d'œil
  // que toutes les épreuves ont un candidat. « Libre » filtré = la liste de ce qui reste.
  const actives = epreuves.filter((e) => e.statut !== "ANNULEE");
  const nbAttribuees = actives.filter((e) => e.candidat_id != null).length;
  const nbLibres = actives.filter((e) => e.candidat_id == null && e.statut === "LIBRE").length;
  const nbPrereservees = actives.filter((e) => e.candidat_id == null && e.statut === "PRERESERVEE").length;
  const nbAutres = actives.length - nbAttribuees - nbLibres - nbPrereservees;
  const nbNonVisibles = actives.filter((e) => e.candidat_id == null && manquesPublication(e, exigence).length > 0).length;
  const horsInscription = actives.filter((e) => e.hors_inscription);
  const libererHorsInscription = async (e: EpreuveFlat) => {
    const ok = await confirm(
      `Libérer l'épreuve de ${e.matiere} du ${formatDateCourte(e.date)} à ${e.heure_debut} attribuée à ${e.candidat_nom} ${e.candidat_prenom ?? ""} ? ` +
      "Elle redevient libre ; le candidat pourra s'inscrire normalement à un triplet.",
      { confirmLabel: "Libérer", danger: true }
    );
    if (!ok) return;
    try {
      await post(`epreuves/${e.id}/liberer-hors-inscription`, {});
      toast.success("Épreuve libérée");
      await loadEpreuves();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Erreur");
    }
  };

  return (
    <div>
      <div className="mb-3">
        <BandeauTripletsSansNumero planningId={planningId} epreuves={epreuves} onFait={loadEpreuves} />
      </div>
      {/* Bilan d'attribution */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 mb-3 text-sm text-gray-900">
        <span>
          <span className="font-semibold">{nbAttribuees} / {actives.length}</span> épreuves attribuées à un candidat
          {nbAttribuees === actives.length && actives.length > 0 && <span className="ml-1.5 text-green-700 font-semibold">✓ tout est attribué</span>}
        </span>
        {nbLibres > 0 && (
          <button onClick={() => setFilterStatut("LIBRE")} className="text-green-800 hover:underline">
            <span className="font-semibold">{nbLibres}</span> libre{nbLibres > 1 ? "s" : ""}
          </button>
        )}
        {nbNonVisibles > 0 && (
          <span
            className="text-orange-800"
            title="Créneaux libres sans salle, examinateur, surveillant ou planche : les candidats ne les voient pas"
          >
            dont <span className="font-semibold">{nbNonVisibles}</span> non visible{nbNonVisibles > 1 ? "s" : ""} des candidats
          </span>
        )}
        {nbPrereservees > 0 && (
          <button onClick={() => setFilterStatut("PRERESERVEE")} className="text-amber-800 hover:underline">
            <span className="font-semibold">{nbPrereservees}</span> préréservée{nbPrereservees > 1 ? "s" : ""}
          </button>
        )}
        {nbAutres > 0 && <span className="text-gray-800"><span className="font-semibold">{nbAutres}</span> autre{nbAutres > 1 ? "s" : ""} (créées, sans candidat)</span>}
      </div>
      {horsInscription.length > 0 && (
        <div className="mb-3 px-4 py-2.5 rounded-xl border border-red-200 bg-red-50 text-sm text-red-800">
          <p className="font-semibold">
            ⚠ {horsInscription.length} épreuve{horsInscription.length > 1 ? "s" : ""} attribuée{horsInscription.length > 1 ? "s" : ""} hors inscription
            (absente{horsInscription.length > 1 ? "s" : ""} de la fiche du candidat, triplet incomplet) :
          </p>
          <ul className="mt-1 space-y-0.5">
            {horsInscription.map((e) => (
              <li key={e.id} className="flex items-center gap-3 flex-wrap">
                <span>{e.candidat_nom} {e.candidat_prenom} — {e.matiere}, {formatDateCourte(e.date)} à {e.heure_debut}</span>
                <button
                  onClick={() => libererHorsInscription(e)}
                  className="text-xs font-semibold px-2.5 py-1 rounded-lg border border-red-300 bg-white text-red-800 hover:bg-red-100 transition"
                >
                  Libérer
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Filtres et tableau : la zone qui passe en plein écran */}
      <div className={pleinEcran ? `${CALQUE_PLEIN_ECRAN} flex flex-col overflow-hidden` : ""}>
      {/* Filtres */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <select
          value={filterDate}
          onChange={(e) => setFilterDate(e.target.value)}
          className="px-3 py-1.5 rounded-lg border bg-white text-sm focus:outline-none focus:ring-2 focus:ring-black/10"
        >
          <option value="">Toutes les dates</option>
          {dates.map((d) => (
            <option key={d} value={d}>{formatDate(d)}</option>
          ))}
        </select>
        <select
          value={filterStatut}
          onChange={(e) => setFilterStatut(e.target.value)}
          className="px-3 py-1.5 rounded-lg border bg-white text-sm focus:outline-none focus:ring-2 focus:ring-black/10"
        >
          <option value="">Tous les statuts</option>
          <option value="LIBRE">Libre</option>
          <option value="PRERESERVEE">Préréservé</option>
          <option value="ATTRIBUEE">Réservé</option>
          <option value="EN_EVALUATION">En évaluation</option>
          <option value="FINALISEE">Finalisé</option>
        </select>
        <select
          value={filterTriplet}
          onChange={(e) => setFilterTriplet(e.target.value)}
          title="Triplet de la matrice de la journée type ; à combiner avec la date"
          className="px-3 py-1.5 rounded-lg border bg-white text-sm focus:outline-none focus:ring-2 focus:ring-black/10"
        >
          <option value="">Tous les triplets</option>
          {triplets.map((tr) => <option key={tr} value={tr}>{tr}</option>)}
          {epreuves.some((e) => !e.triplet) && <option value="__sans">Sans triplet</option>}
        </select>
        <span className="text-xs text-gray-700 ml-auto">{filtered.length} créneau(x)</span>
        <Btn label="Exporter (Excel / CSV)" icon={Download} small variant="ghost" onClick={exporter} disabled={filtered.length === 0} />
        <BoutonPleinEcran {...plein} />
      </div>

      {/* Barre de suppression de journées sélectionnées */}
      {selectedDates.size > 0 && (
        <div className="flex items-center gap-3 mb-4 px-4 py-2.5 rounded-xl border border-red-200 bg-red-50">
          <span className="text-xs font-semibold text-red-700">{selectedDates.size} journée(x) sélectionnée(s)</span>
          <button
            onClick={deleteSelectedDays}
            disabled={deletingDays}
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-red-600 text-white font-medium hover:bg-red-700 transition disabled:opacity-50"
          >
            {deletingDays ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            Supprimer
          </button>
          <button onClick={() => setSelectedDates(new Set())} className="text-xs text-gray-700 hover:text-black transition ml-auto">
            Annuler
          </button>
        </div>
      )}

      {/* Tableau croisé — border-separate : avec border-collapse, les bordures des cellules
          figées disparaissent au défilement */}
      <div
        ref={scrollRef}
        onPointerDown={onScrollPointerDown}
        onPointerMove={onScrollPointerMove}
        onPointerUp={endScrollDrag}
        onPointerLeave={endScrollDrag}
        className={`overflow-x-auto rounded-xl border bg-white shadow-sm overflow-y-auto ${pleinEcran ? "flex-1 min-h-0" : "max-h-[72vh]"} ${dragging ? "cursor-grabbing select-none" : "cursor-grab"}`}
      >
        <table className="text-sm border-separate border-spacing-0 min-w-max">
          <thead className="sticky top-0 z-20">
            {/* Ligne 1 : en-têtes matières (h-10) */}
            <tr className="h-10 bg-gray-100">
              <th rowSpan={2} className="sticky left-0 z-30 bg-gray-100 w-[92px] min-w-[92px] max-w-[92px] px-3 text-left text-xs font-semibold text-gray-900 whitespace-nowrap border-b border-gray-300">Statut</th>
              <th rowSpan={2} className="sticky left-[92px] z-30 bg-gray-100 w-[80px] min-w-[80px] max-w-[80px] px-2 text-left text-xs font-semibold text-gray-900 whitespace-nowrap border-b border-gray-300">Dép. prépa</th>
              <th rowSpan={2} className="sticky left-[172px] z-30 bg-gray-100 w-[80px] min-w-[80px] max-w-[80px] px-2 text-left text-xs font-semibold text-gray-900 whitespace-nowrap border-b border-gray-300">Dép. exam</th>
              <th rowSpan={2} className="sticky left-[252px] z-30 bg-gray-100 w-[80px] min-w-[80px] max-w-[80px] px-2 text-left text-xs font-semibold text-gray-900 whitespace-nowrap border-b border-r-2 border-gray-300">Fin exam</th>
              {matieres.map((m, i) => (
                <th
                  key={m}
                  colSpan={4}
                  className={`px-3 text-center text-sm font-bold text-gray-900 whitespace-nowrap border-b border-gray-200 ${i > 0 ? "border-l-2 border-l-gray-300" : ""}`}
                >
                  {m}
                </th>
              ))}
            </tr>
            {/* Ligne 2 : sous-colonnes par matière (h-8) */}
            <tr className="h-8 bg-gray-50 text-xs text-gray-800">
              {matieres.map((m, i) => (
                <React.Fragment key={m}>
                  <th className={`px-3 min-w-[170px] text-left font-medium border-b border-gray-300 ${i > 0 ? "border-l-2 border-l-gray-300" : ""}`}>Candidat</th>
                  <th className="px-3 min-w-[120px] text-left font-medium border-b border-gray-300">Examinateur</th>
                  <th className="px-3 min-w-[110px] text-left font-medium border-b border-gray-300">Salle</th>
                  <th className="px-3 min-w-[110px] text-left font-medium border-b border-gray-300">Surveillant</th>
                </React.Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...rowsByDate.entries()].map(([date, dateRows]) => (
              <React.Fragment key={date}>
                {/* En-tête de date, figé sous les deux lignes d'en-tête (40 + 32 px) : la date reste
                    visible en permanence, quel que soit le défilement */}
                <tr>
                  <td
                    colSpan={4 + matieres.length * 4}
                    className="sticky top-[72px] z-[15] h-9 px-3 bg-gray-100 border-b border-gray-300 text-sm font-bold text-gray-900"
                  >
                    <label className="sticky left-3 inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedDates.has(date)}
                        onChange={(e) => {
                          setSelectedDates((prev) => {
                            const next = new Set(prev);
                            e.target.checked ? next.add(date) : next.delete(date);
                            return next;
                          });
                        }}
                        title="Sélectionner cette journée pour suppression"
                        className="cursor-pointer"
                      />
                      {formatDate(date)}
                    </label>
                  </td>
                </tr>
                {dateRows.map((row) => {
                  const key = `${row.date}|${row.heure_debut}`;
                  const rs = rowStatut(row.byMat);
                  // Fond opaque sur toutes les cellules : la teinte du statut reste identique entre
                  // les colonnes figées et le reste de la ligne, survol compris
                  const fond =
                    rs === "LIBRE" ? "bg-green-50 group-hover:bg-green-100"
                    : rs === "PRERESERVEE" ? "bg-amber-50 group-hover:bg-amber-100"
                    : rs === "ATTRIBUEE" ? "bg-blue-50 group-hover:bg-blue-100"
                    : "bg-white group-hover:bg-gray-50";
                  const cellule = `px-3 py-1.5 align-top border-b border-black/10 ${fond}`;
                  // Hauteur fixe : avec plusieurs épreuves dans une matière, les colonnes restent
                  // alignées ligne à ligne. Double hauteur pour toute la ligne quand une de ses
                  // épreuves a un 2ᵉ examinateur ou un 2ᵉ surveillant (un nom par ligne).
                  const double = matieres.some((m) => (row.byMat[m] ?? []).some((e) => e.examinateur2_nom || e.surveillant2_nom));
                  const ligne = `${double ? "h-10" : "h-6"} flex items-center whitespace-nowrap`;
                  const nomCourtTab = (nom: string | null | undefined, prenom: string | null | undefined) =>
                    nom ? `${nom}${prenom ? " " + prenom[0] + "." : ""}` : null;
                  // Un ou deux noms, l'un sous l'autre
                  const deuxNoms = (n1: string | null, n2: string | null) =>
                    n2 ? (
                      <div className="flex flex-col leading-[18px]">
                        <span>{n1 ?? "—"}</span>
                        <span>{n2}</span>
                      </div>
                    ) : (n1 ?? "—");

                  return (
                    <tr key={key} className="group">
                      {/* Statut et horaires — figés */}
                      <td className={`sticky left-0 z-10 w-[92px] min-w-[92px] max-w-[92px] whitespace-nowrap ${cellule}`}>
                        {/* Un seul statut : son badge ; plusieurs : un badge par statut présent, l'un
                            sous l'autre (le nombre de chacun au survol) */}
                        {(() => {
                          const cumul = cumulStatuts(row.byMat);
                          if (cumul.length <= 1) return <div className={ligne}>{statutBadgeCell(cumul[0]?.[0] ?? rs)}</div>;
                          return (
                            <div
                              className="flex flex-col items-start gap-0.5 py-0.5"
                              title={cumul.map(([st, nb]) => `${nb} × ${st}`).join(" · ")}
                            >
                              {cumul.map(([st]) => (
                                <span key={st} className="leading-none">{statutBadgeCell(st)}</span>
                              ))}
                            </div>
                          );
                        })()}
                      </td>
                      <td className={`sticky left-[92px] z-10 w-[80px] min-w-[80px] max-w-[80px] !px-2 text-[13px] text-gray-700 tabular-nums ${cellule}`}>
                        <div className={ligne}>{debPrepaMap.get(key) ?? "—"}</div>
                      </td>
                      <td className={`sticky left-[172px] z-10 w-[80px] min-w-[80px] max-w-[80px] !px-2 text-sm font-semibold text-gray-900 tabular-nums ${cellule}`}>
                        <div className={ligne}>{row.heure_debut}</div>
                      </td>
                      <td className={`sticky left-[252px] z-10 w-[80px] min-w-[80px] max-w-[80px] !px-2 text-[13px] text-gray-700 tabular-nums border-r-2 border-r-gray-300 ${cellule}`}>
                        <div className={ligne}>{row.heure_fin}</div>
                      </td>
                      {/* Par matière */}
                      {matieres.map((m, i) => {
                        const eps = row.byMat[m] ?? [];
                        const separateur = i > 0 ? "border-l-2 border-l-gray-300" : "";
                        if (eps.length === 0) {
                          return (
                            <React.Fragment key={m}>
                              <td className={`text-[13px] text-gray-700 ${separateur} ${cellule}`} colSpan={4}>
                                <div className={ligne}>—</div>
                              </td>
                            </React.Fragment>
                          );
                        }
                        return (
                          <React.Fragment key={m}>
                            {/* Candidat */}
                            <td className={`${separateur} ${cellule}`}>
                              {eps.map((e) => (
                                <div key={e.id} className={ligne}>
                                  {e.candidat_nom ? (
                                    <span className="font-semibold text-sm text-gray-900">
                                      <LienCandidat planningId={planningId} candidatId={e.candidat_id} nomComplet={`${e.candidat_nom} ${e.candidat_prenom ?? ""}`.trim()}>
                                        {e.candidat_nom} {e.candidat_prenom}
                                      </LienCandidat>
                                      {/* Pointage du surveillant le jour J */}
                                      {e.statut !== "ABSENT" && e.presence_le && (
                                        <span
                                          className="ml-1.5 text-[11px] font-semibold text-green-800"
                                          title="Pointé présent par le surveillant"
                                        >
                                          ✓ {new Date(e.presence_le).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}
                                        </span>
                                      )}
                                      {e.incident && (
                                        <span
                                          className="ml-1.5 text-[11px] font-semibold text-amber-800 cursor-help"
                                          title={`Incident signalé${e.incident_par ? ` par ${e.incident_par}` : ""} : ${e.incident}`}
                                        >
                                          ⚠ Incident
                                        </span>
                                      )}
                                    </span>
                                  ) : manquesPublication(e, exigence).length > 0 ? (
                                    <span
                                      className="text-[11px] font-semibold text-orange-800"
                                      title={exigence === "SALLE" ? "Créneau libre invisible des candidats tant que la salle n'est pas affectée" : "Créneau libre invisible des candidats tant que salle, examinateur, surveillant et planche ne sont pas affectés"}
                                    >
                                      Non visible · manque{" "}
                                      <LiensManques manques={manquesPublication(e, exigence)} planningId={planningId} date={e.date} matiere={e.matiere} heure={e.heure_debut} />
                                    </span>
                                  ) : (
                                    <span className="text-gray-700 text-[13px]">—</span>
                                  )}
                                </div>
                              ))}
                            </td>
                            {/* Examinateur */}
                            <td className={cellule}>
                              {eps.map((e) => (
                                <div key={e.id} className={`${ligne} text-[13px] text-gray-800`}>
                                  {deuxNoms(nomCourtTab(e.examinateur_nom, e.examinateur_prenom), nomCourtTab(e.examinateur2_nom, e.examinateur2_prenom))}
                                </div>
                              ))}
                            </td>
                            {/* Salle */}
                            <td className={cellule}>
                              {eps.map((e) => (
                                <div key={e.id} className={`${ligne} text-[13px] text-gray-800`}>
                                  {e.salle_intitule ? (
                                    <span>
                                      {e.salle_preparation_intitule && (
                                        <span className="text-gray-700" title="Salle préparation">{e.salle_preparation_intitule} → </span>
                                      )}
                                      <span title="Salle oral">{e.salle_intitule}</span>
                                    </span>
                                  ) : "—"}
                                </div>
                              ))}
                            </td>
                            {/* Surveillant(s) — le 2ᵉ sous le 1er */}
                            <td className={cellule}>
                              {eps.map((e) => (
                                <div key={e.id} className={`${ligne} text-[13px] text-gray-800`}>
                                  {deuxNoms(nomCourtTab(e.surveillant_nom, e.surveillant_prenom), nomCourtTab(e.surveillant2_nom, e.surveillant2_prenom))}
                                </div>
                              ))}
                            </td>
                          </React.Fragment>
                        );
                      })}
                    </tr>
                  );
                })}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>
      </div>
    </div>
  );
}

// ── Section : Vue journée ──────────────────────────────────────────────────────
export function PlanningDaySection({
  planning,
  journeeTypes,
  onBack,
}: {
  planning: Planning;
  journeeTypes: JourneeType[];
  onBack: () => void;
}) {
  const [viewMode, setViewMode] = useFiltre<"journee" | "tableau" | "triplets">("planning:vue", "journee");
  const [daySubView, setDaySubView] = useState<"triplets" | "creneaux">("creneaux");
  // Plein écran de la Vue journée : barre de dates, sous-onglets et créneaux
  const plein = usePleinEcran();
  // Jour affiché : le dernier choisi sur ce planning (retenu dans le navigateur, même après
  // fermeture), sinon le premier jour du planning
  const cleJour = `planning:jour:${planning.id}`;
  const [date, setDate] = useState(() => {
    try {
      const d = localStorage.getItem(cleJour);
      if (d && d >= planning.date_debut && d <= planning.date_fin) return d;
    } catch {}
    return planning.date_debut;
  });
  useEffect(() => {
    try { localStorage.setItem(cleJour, date); } catch {}
  }, [cleJour, date]);
  const [dayData, setDayData] = useState<DayViewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [applyModal, setApplyModal] = useState(false);
  const [regenDj, setRegenDj] = useState<DemiJournee | null>(null);

  const loadDay = useCallback(async () => {
    setLoading(true);
    try {
      const data = await get<DayViewData>(
        `plannings/${planning.id}/day?date=${date}`
      );
      setDayData(data);
    } catch {
      setDayData({ planning_id: planning.id, date, demi_journees: [] });
    } finally {
      setLoading(false);
    }
  }, [planning.id, date]);

  useEffect(() => {
    if (viewMode === "journee") loadDay();
  }, [loadDay, viewMode]);

  // Export de la journée affichée, selon le sous-onglet actif
  const exporterJournee = () => {
    if (!dayData) return;
    const eps = dayData.demi_journees.flatMap((dj) => dj.epreuves.map((e) => ({ ...e, session: dj.type === "MATIN" ? "Matin" : "Après-midi" })));
    const ligne = (e: (typeof eps)[number]) => [
      formatDateCourte(date), e.session, e.matiere, heurePrepa(e.heure_debut, e.preparation_minutes) ?? "",
      hm(e.heure_debut), hm(e.heure_fin), e.salle_preparation_intitule, e.salle_intitule,
      EPREUVE_STATUT_LABEL[e.statut] ?? e.statut,
    ];
    const parHeure = (a: (typeof eps)[number], b: (typeof eps)[number]) =>
      hm(a.heure_debut).localeCompare(hm(b.heure_debut)) || a.matiere.localeCompare(b.matiere, "fr");
    const entetes = ["Date", "Session", "Matière", "Dép. prépa", "Dép. exam", "Fin exam", "Salle préparation", "Salle", "Statut"];
    const candidat = (e: (typeof eps)[number]) => (e.candidat_nom ? `${e.candidat_nom} ${e.candidat_prenom ?? ""}`.trim() : "");
    if (daySubView === "triplets") {
      // Une ligne par épreuve, regroupées par candidat (puis les créneaux sans candidat)
      const avec = eps.filter((e) => e.candidat_id != null);
      const premiere = new Map<number, string>();
      for (const e of avec) {
        const h = hm(e.heure_debut);
        if (!premiere.has(e.candidat_id!) || h < premiere.get(e.candidat_id!)!) premiere.set(e.candidat_id!, h);
      }
      avec.sort((a, b) =>
        premiere.get(a.candidat_id!)!.localeCompare(premiere.get(b.candidat_id!)!) ||
        candidat(a).localeCompare(candidat(b), "fr") || parHeure(a, b));
      const sans = eps.filter((e) => e.candidat_id == null && e.statut !== "ANNULEE").sort(parHeure);
      telechargerCsv(
        `planning_${slugFichier(planning.nom)}_association_triplets_${formatDateCourte(date)}.csv`,
        ["Candidat", ...entetes],
        [...avec, ...sans].map((e) => [candidat(e), ...ligne(e)]),
      );
    } else {
      telechargerCsv(
        `planning_${slugFichier(planning.nom)}_creneaux_${formatDateCourte(date)}.csv`,
        [...entetes, "Candidat"],
        // Matin puis après-midi, par heure de début
        [...eps].sort((a, b) => (a.session === b.session ? 0 : a.session === "Matin" ? -1 : 1) || parHeure(a, b))
          .map((e) => [...ligne(e), candidat(e)]),
      );
    }
  };

  return (
    <div className="w-full">
      {/* Header */}
      <div className="flex items-center gap-3 mb-5">
        <button
          onClick={onBack}
          className="h-9 w-9 rounded-lg border bg-white shadow-sm grid place-items-center hover:bg-black/[0.02] transition"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <div>
          <p className="text-xs text-gray-700 uppercase tracking-wide">Planning</p>
          <h2 className="text-xl font-semibold leading-tight">{planning.nom}</h2>
        </div>
        <StatutBadge statut={planning.statut} />
      </div>

      {/* Onglets Vue journée / Vue tableau / Vue triplets */}
      <div className="flex gap-1 mb-5 border-b border-black/10">
        {(["journee", "tableau", "triplets"] as const).map((m) => (
          <button
            key={m}
            onClick={() => setViewMode(m)}
            className={`px-4 py-2 text-sm font-medium rounded-t-lg transition -mb-px border border-b-0 ${
              viewMode === m
                ? "bg-white border-black/10 text-black"
                : "border-transparent text-gray-700 hover:text-black"
            }`}
          >
            {m === "journee" ? "Vue journée" : m === "tableau" ? "Vue tableau" : "Vue triplets"}
          </button>
        ))}
      </div>

      {viewMode === "tableau" ? (
        <PlanningTableauView planningId={planning.id} planning={planning} />
      ) : viewMode === "triplets" ? (
        <TripletsAdminView planningId={planning.id} planningNom={planning.nom} />
      ) : (
        <>
          <div className={plein.pleinEcran ? `${CALQUE_PLEIN_ECRAN} overflow-auto` : ""}>
          {/* Date bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
            <div className="flex items-center gap-2">
              <button
                onClick={() => setDate(addDays(date, -1))}
                className="h-9 w-9 rounded-lg border bg-white shadow-sm grid place-items-center hover:bg-black/[0.02] transition"
                disabled={date <= planning.date_debut}
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <input
                type="date"
                value={date}
                min={planning.date_debut}
                max={planning.date_fin}
                onChange={(e) => setDate(e.target.value)}
                className="px-3 py-2 rounded-lg border bg-white shadow-sm text-sm focus:outline-none focus:ring-2 focus:ring-black/10"
              />
              <button
                onClick={() => setDate(addDays(date, 1))}
                className="h-9 w-9 rounded-lg border bg-white shadow-sm grid place-items-center hover:bg-black/[0.02] transition"
                disabled={date >= planning.date_fin}
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <span className="text-sm text-gray-700 hidden sm:block">{formatDate(date)}</span>
            </div>
            <div className="flex gap-2">
              <Btn label="Appliquer un gabarit" icon={Wand2} onClick={() => setApplyModal(true)} />
              <Btn label="Rafraîchir" icon={RefreshCw} onClick={loadDay} variant="ghost" small />
              <Btn label="Exporter (Excel / CSV)" icon={Download} onClick={exporterJournee} variant="ghost" small
                disabled={loading || !dayData || dayData.demi_journees.length === 0} />
              <BoutonPleinEcran {...plein} />
            </div>
          </div>

          {/* Sous-onglets Triplets / Créneaux */}
          {!loading && dayData && dayData.demi_journees.length > 0 && (
            <div className="flex gap-1 mb-4 border-b border-black/8">
              {(["creneaux", "triplets"] as const).map(v => (
                <button key={v} onClick={() => setDaySubView(v)}
                  className={`px-4 py-1.5 text-xs font-semibold rounded-t-lg transition -mb-px border border-b-0 ${
                    daySubView === v ? "bg-white border-black/10 text-black" : "border-transparent text-gray-700 hover:text-black"
                  }`}>
                  {v === "triplets" ? "Association triplets" : "Vue créneaux"}
                </button>
              ))}
            </div>
          )}

          {/* Gabarit appliqué à la date */}
          {!loading && dayData && dayData.demi_journees.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mb-4 rounded-lg border border-black/10 bg-black/[0.02] px-3 py-2 text-sm text-gray-900">
              <Wand2 className="h-4 w-4 text-gray-800" />
              <span className="font-medium">Gabarit appliqué :</span>
              <span className="font-semibold">{resumeGabarits(dayData.demi_journees)}</span>
              {dateApplication(dayData.demi_journees) && (
                <span className="text-gray-700">· appliqué {dateApplication(dayData.demi_journees)}</span>
              )}
            </div>
          )}

          {/* Day content */}
          {loading ? (
            <div className="flex justify-center py-16 text-gray-700"><Spinner /></div>
          ) : !dayData || dayData.demi_journees.length === 0 ? (
            <div className="rounded-xl border border-dashed border-black/15 p-14 text-center">
              <CalendarDays className="h-8 w-8 mx-auto mb-3 text-gray-700" />
              <p className="text-gray-700 font-medium">Aucune demi-journée</p>
              <p className="text-sm text-gray-700 mt-1">
                Cliquez sur &laquo; Appliquer un gabarit &raquo; pour générer les créneaux de cette journée.
              </p>
            </div>
          ) : daySubView === "triplets" ? (
            <TripletAssociationView dayData={dayData} />
          ) : (
            <div className="space-y-5">
              {dayData.demi_journees.map((dj) => {
                return (
                  <DemiJourneeCard
                    key={dj.id}
                    dj={dj}
                    planningId={planning.id}
                    date={dayData.date}
                    epreuvesJour={dayData.demi_journees.flatMap((d) => d.epreuves)}
                    onRegen={() => setRegenDj(dj)}
                    onRefresh={loadDay}
                  />
                );
              })}
            </div>
          )}
          </div>

          {/* Modals */}
          <Modal open={applyModal} onClose={() => setApplyModal(false)} title="Appliquer un gabarit" wide>
            {journeeTypes.length === 0 ? (
              <p className="text-sm text-gray-800">
                Aucune journée type disponible. Créez-en une dans la section &laquo; Journées types &raquo;.
              </p>
            ) : (
              <ApplyForm
                planningId={planning.id}
                date={date}
                dateDebut={planning.date_debut}
                dateFin={planning.date_fin}
                journeeTypes={journeeTypes}
                onSuccess={() => { setApplyModal(false); loadDay(); }}
              />
            )}
          </Modal>

          <Modal
            open={!!regenDj}
            onClose={() => setRegenDj(null)}
            title={`Régénérer — ${regenDj?.type === "MATIN" ? "Matin" : "Après-midi"}`}
          >
            {regenDj && (
              <RegenForm
                demiJourneeId={regenDj.id}
                onSuccess={() => { setRegenDj(null); loadDay(); }}
              />
            )}
          </Modal>
        </>
      )}
    </div>
  );
}

// ── Vue association triplets (par candidat, journée complète) ─────────────────

function TripletAssociationView({ dayData }: { dayData: DayViewData }) {
  // Toutes les épreuves de la journée (matin + après-midi fusionnés)
  const allEpreuves = dayData.demi_journees.flatMap(dj =>
    dj.epreuves.map(e => ({ ...e, djType: dj.type }))
  );
  type EpreuveJour = (typeof allEpreuves)[number];

  // Matières présentes, triées alphabétiquement
  const allMatieres = [...new Set(allEpreuves.map(e => e.matiere))].sort((a, b) => a.localeCompare(b, "fr"));
  // Une journée mixte ESH/HGG : chaque candidat ne passe que l'une des deux → N-1 épreuves
  const upper = new Set(allMatieres.map(m => m.toUpperCase()));
  const nbAttendu = upper.has("ESH") && upper.has("HGG") ? allMatieres.length - 1 : allMatieres.length;

  // Un triplet = les épreuves d'UN candidat (à des horaires différents, par rotation) —
  // jamais une ligne horaire : c'est ce qui éparpillait un même candidat sur plusieurs
  // "triplets" T1, T2… dès qu'il s'inscrivait.
  const candidatMap = new Map<number, { nom: string; prenom: string; epreuves: EpreuveJour[] }>();
  for (const ep of allEpreuves) {
    if (ep.candidat_id == null) continue;
    if (!candidatMap.has(ep.candidat_id)) {
      candidatMap.set(ep.candidat_id, { nom: ep.candidat_nom ?? "", prenom: ep.candidat_prenom ?? "", epreuves: [] });
    }
    candidatMap.get(ep.candidat_id)!.epreuves.push(ep);
  }
  const triplets = [...candidatMap.entries()]
    .map(([id, c]) => ({
      id,
      nom: c.nom,
      prenom: c.prenom,
      epreuves: [...c.epreuves].sort((a, b) => hm(a.heure_debut).localeCompare(hm(b.heure_debut))),
    }))
    .sort((a, b) => hm(a.epreuves[0]?.heure_debut ?? "").localeCompare(hm(b.epreuves[0]?.heure_debut ?? "")));

  // Épreuves sans candidat (non annulées) : libres OU préréservées
  const sansCandidat = allEpreuves
    .filter(e => e.candidat_id == null && e.statut !== "ANNULEE")
    .sort((a, b) => hm(a.heure_debut).localeCompare(hm(b.heure_debut)) || a.matiere.localeCompare(b.matiere, "fr"));
  const nbLibres = sansCandidat.filter(e => e.statut === "LIBRE").length;
  const nbPrereservees = sansCandidat.filter(e => e.statut === "PRERESERVEE").length;

  const horaire = (ep: EpreuveJour) => {
    const prepa = heurePrepa(ep.heure_debut, ep.preparation_minutes);
    return (
      <span className="tabular-nums">
        {prepa && <span className="text-gray-700">Prépa {prepa} · </span>}
        <span className="font-semibold text-gray-900">{hm(ep.heure_debut)} – {hm(ep.heure_fin)}</span>
      </span>
    );
  };
  const salles = (ep: EpreuveJour) =>
    ep.salle_intitule || ep.salle_preparation_intitule ? (
      <span className="text-gray-800">
        {ep.salle_preparation_intitule && <>Prépa {ep.salle_preparation_intitule} · </>}
        {ep.salle_intitule ? <>Salle {ep.salle_intitule}</> : <span className="italic">salle non assignée</span>}
      </span>
    ) : (
      <span className="italic text-gray-700">Salle non assignée</span>
    );

  if (triplets.length === 0 && sansCandidat.length === 0) {
    return <p className="text-sm text-gray-800 text-center py-10">Aucune épreuve pour cette date.</p>;
  }

  return (
    <div className="space-y-4">
      {/* Résumé */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1 px-1 text-sm text-gray-900">
        <span><span className="font-semibold">{triplets.length}</span> candidat{triplets.length > 1 ? "s" : ""} inscrit{triplets.length > 1 ? "s" : ""}</span>
        <span><span className="font-semibold">{nbLibres}</span> créneau{nbLibres > 1 ? "x" : ""} libre{nbLibres > 1 ? "s" : ""}</span>
        {nbPrereservees > 0 && (
          <span><span className="font-semibold">{nbPrereservees}</span> préréservé{nbPrereservees > 1 ? "s" : ""}</span>
        )}
        <span className="text-gray-700">{allMatieres.join(" · ")}</span>
      </div>

      {/* Triplets attribués : une ligne = un candidat et ses épreuves */}
      {triplets.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-black/10 bg-white">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-gray-50">
                <th className="px-3 py-2.5 text-left text-xs font-semibold text-gray-900 border-b border-black/10">Candidat</th>
                {allMatieres.map(m => (
                  <th key={m} className="px-3 py-2.5 text-left text-xs font-semibold text-gray-900 border-b border-black/10 whitespace-nowrap">{m}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {triplets.map(t => {
                const incomplet = t.epreuves.length < nbAttendu;
                return (
                  <tr key={t.id} className="border-b border-black/5 last:border-0 align-top">
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <div className="font-semibold text-gray-900">
                        <LienCandidat planningId={dayData.planning_id} candidatId={t.id} nomComplet={`${t.nom} ${t.prenom}`.trim()}>
                          {t.nom} {t.prenom}
                        </LienCandidat>
                      </div>
                      {incomplet && (
                        <div className="mt-1 text-xs font-medium text-red-700">
                          Triplet incomplet : {t.epreuves.length}/{nbAttendu} épreuves
                        </div>
                      )}
                    </td>
                    {allMatieres.map(matiere => {
                      const eps = t.epreuves.filter(e => e.matiere === matiere);
                      if (eps.length === 0) return (
                        <td key={matiere} className="px-3 py-2.5 text-gray-700">—</td>
                      );
                      return (
                        <td key={matiere} className="px-2 py-1.5">
                          {eps.map(ep => (
                            <div key={ep.id} className={`rounded-lg border px-2.5 py-1.5 mb-1 last:mb-0 text-xs space-y-0.5 ${statutEpreuveCls(ep.statut)}`}>
                              <div>{horaire(ep)}</div>
                              <div>{salles(ep)}</div>
                              <div className="font-semibold">
                                {ep.djType === "MATIN" ? "Matin" : "Après-midi"} · {EPREUVE_STATUT_LABEL[ep.statut] ?? ep.statut}
                              </div>
                            </div>
                          ))}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-gray-800 px-1">Aucun candidat inscrit sur cette journée pour l&apos;instant.</p>
      )}

      {/* Épreuves sans candidat */}
      {sansCandidat.length > 0 && (
        <div className="rounded-xl border border-black/10 bg-white overflow-hidden">
          <div className="px-4 py-2.5 border-b border-black/10 bg-gray-50 flex items-center gap-2">
            <span className="text-sm font-semibold text-gray-900">Créneaux sans candidat</span>
            <span className="text-xs text-gray-800">{sansCandidat.length} épreuve{sansCandidat.length > 1 ? "s" : ""}</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr>
                  {["Matière", "Session", "Horaire", "Salle", "Statut"].map(h => (
                    <th key={h} className="px-3 py-2 text-left text-xs font-semibold text-gray-900 border-b border-black/10">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sansCandidat.map(ep => (
                  <tr key={ep.id} className="border-b border-black/5 last:border-0">
                    <td className="px-3 py-1.5 font-medium text-gray-900">{ep.matiere}</td>
                    <td className="px-3 py-1.5 text-gray-900">{ep.djType === "MATIN" ? "Matin" : "Après-midi"}</td>
                    <td className="px-3 py-1.5 whitespace-nowrap">{horaire(ep)}</td>
                    <td className="px-3 py-1.5">{salles(ep)}</td>
                    <td className="px-3 py-1.5">
                      <span className={`inline-block px-2 py-0.5 rounded-full border text-[11px] font-semibold ${statutEpreuveCls(ep.statut)}`}>
                        {EPREUVE_STATUT_LABEL[ep.statut] ?? ep.statut}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Vue triplets (édition — préréserver / libérer) ─────────────────────────────
// Distincte de TripletAssociationView (qui montre les triplets déjà ASSIGNÉS d'une
// journée) : celle-ci liste TOUS les triplets de tout le planning avec leur état réel
// (Libre, Préréservé, Attribué à un candidat, ou Incomplet) et permet de préréserver /
// libérer ceux qui sont disponibles.

const TRIPLET_ETAT: Record<string, { label: string; cls: string }> = {
  LIBRE:        { label: "Libre",         cls: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  PRERESERVEE:  { label: "Préréservé",    cls: "bg-amber-50 text-amber-700 border-amber-200" },
  ATTRIBUEE:    { label: "Attribué",      cls: "bg-blue-50 text-blue-700 border-blue-200" },
  INCOMPLET:    { label: "Incomplet",     cls: "bg-red-50 text-red-600 border-red-200" },
  INDISPONIBLE: { label: "Indisponible",  cls: "bg-gray-100 text-gray-700 border-gray-200" },
};

// Ce que signifie chaque état — affiché en légende au-dessus de la liste.
const TRIPLET_ETAT_AIDE: Record<string, string> = {
  LIBRE: "les 3 épreuves sont libres : un candidat peut le choisir, ou vous pouvez le préréserver.",
  PRERESERVEE: "mis de côté sans candidat : invisible pour les candidats jusqu'à ce qu'il soit libéré.",
  ATTRIBUEE: "réservé par un candidat inscrit.",
  INDISPONIBLE: "une partie de ses épreuves est préréservée via un autre triplet : il ne peut plus être complété tel quel.",
  INCOMPLET: "impossible de former les 3 épreuves (créneau manquant dans le planning, épreuve déjà prise, ou attribution hors inscription).",
};

// Couleur d'une pastille d'épreuve selon SON statut propre (pas celui du triplet).
const EPREUVE_STATUT_CLS: Record<string, string> = {
  LIBRE: "bg-emerald-50 border-emerald-200 text-emerald-700",
  PRERESERVEE: "bg-amber-50 border-amber-200 text-amber-700",
  ATTRIBUEE: "bg-blue-50 border-blue-200 text-blue-700",
  MANQUANTE: "bg-white border-dashed border-red-300 text-red-500",
};

function TripletsAdminView({ planningId, planningNom }: { planningId: number; planningNom: string }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [triplets, setTriplets] = useState<TripletDisponible[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterDate, setFilterDate] = useState("");
  const [filterEtat, setFilterEtat] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  // Triplets Libres cochés, à préréserver d'un coup (clé tripletKey)
  const [selection, setSelection] = useState<Set<string>>(new Set());

  const load = useCallback(() => {
    setLoading(true);
    get<TripletDisponible[]>(`gestion-candidats/${planningId}/triplets?tous=1`)
      .then((t) => { setTriplets(t); setSelection(new Set()); })
      .catch(() => setTriplets([]))
      .finally(() => setLoading(false));
  }, [planningId]);

  useEffect(() => { load(); }, [load]);

  const tripletKey = (t: TripletDisponible) => `${t.date}|${t.heure_debut}|${t.epreuves.map((e) => e.id).join(",")}`;
  // Ordre de la matrice de la journée type (T1, T2…), sinon par heure
  const ordreTriplet = (a: TripletDisponible, b: TripletDisponible) =>
    (a.numero ?? Infinity) - (b.numero ?? Infinity) || a.heure_debut.localeCompare(b.heure_debut);

  const toggle = async (t: TripletDisponible) => {
    const key = tripletKey(t);
    setBusy(key);
    try {
      const action = t.type_slot === "LIBRE" ? "prereserver" : "liberer";
      await post(`gestion-candidats/${planningId}/triplets/${action}`, { epreuve_ids: t.epreuves.map((e) => e.id) });
      toast.success(t.type_slot === "LIBRE" ? "Triplet préréservé" : "Triplet libéré");
      load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(null);
    }
  };

  const basculerSelection = (cles: string[], cocher: boolean) =>
    setSelection((prev) => {
      const next = new Set(prev);
      cles.forEach((k) => (cocher ? next.add(k) : next.delete(k)));
      return next;
    });

  // Préréserve tous les triplets cochés en une requête : tout ou rien (refus si l'une des
  // épreuves n'est plus libre, ex. prise entre-temps par un candidat)
  const prereserverSelection = async () => {
    const choisis = triplets.filter((t) => t.type_slot === "LIBRE" && selection.has(tripletKey(t)));
    if (choisis.length === 0) return;
    setBusy("selection");
    try {
      const ids = [...new Set(choisis.flatMap((t) => t.epreuves.map((e) => e.id)))];
      await post(`gestion-candidats/${planningId}/triplets/prereserver`, { epreuve_ids: ids });
      toast.success(`${choisis.length} triplet(s) préréservé(s)`);
      load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Erreur");
      load();
    } finally {
      setBusy(null);
    }
  };

  // Ouvre d'un coup toutes les épreuves préréservées d'une journée (tous filtres confondus)
  const aDesPrereservees = (date: string) =>
    triplets.some((t) => t.date === date && t.epreuves.some((e) => e.statut === "PRERESERVEE"));
  const ouvrirJournee = async (date: string) => {
    if (!await confirm(
      `Ouvrir aux inscriptions la journée du ${formatDate(date)} ? Toutes ses épreuves préréservées redeviennent libres, y compris celles mises de côté pour un candidat précis.`,
      { confirmLabel: "Ouvrir la journée" },
    )) return;
    setBusy(`jour|${date}`);
    try {
      const r = await post<{ ouvertes: number; non_visibles: number }>(`gestion-candidats/${planningId}/journee/ouvrir`, { date });
      if (r.non_visibles > 0) {
        toast.warning(`${r.ouvertes} épreuve(s) ouverte(s), dont ${r.non_visibles} encore invisible(s) des candidats : affectations manquantes`);
      } else {
        toast.success(`Journée ouverte : ${r.ouvertes} épreuve(s) libérée(s)`);
      }
      load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Erreur");
    } finally {
      setBusy(null);
    }
  };

  const dates = [...new Set(triplets.map((t) => t.date))].sort();
  const filtered = triplets
    .filter((t) => !filterDate || t.date === filterDate)
    .filter((t) => !filterEtat || t.type_slot === filterEtat);
  const byDate = new Map<string, TripletDisponible[]>();
  for (const t of filtered) {
    if (!byDate.has(t.date)) byDate.set(t.date, []);
    byDate.get(t.date)!.push(t);
  }

  // Export : une ligne par triplet, avec les filtres de l'affichage
  const exporter = () => {
    const lignes = [...filtered]
      .sort((a, b) => a.date.localeCompare(b.date) || ordreTriplet(a, b))
      .map((t) => [
        formatDateCourte(t.date), t.numero != null ? `T${t.numero}` : "", t.heure_debut,
        t.epreuves.map((e) => `${e.matiere} ${e.heure_debut}${e.statut === "MANQUANTE" ? " (manquante)" : ""}`).join(" · "),
        TRIPLET_ETAT[t.type_slot]?.label ?? t.type_slot,
        t.candidat_nom ? `${t.candidat_nom} ${t.candidat_prenom ?? ""}`.trim() : "",
        t.motif,
      ]);
    telechargerCsv(
      `planning_${slugFichier(planningNom)}_triplets${filterDate ? "_" + formatDateCourte(filterDate) : ""}.csv`,
      ["Date", "Triplet", "Heure", "Épreuves", "État", "Candidat", "Motif"],
      lignes,
    );
  };

  if (loading) return <div className="flex justify-center py-16 text-gray-700"><Spinner /></div>;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <p className="text-sm text-gray-800">
          État de chaque triplet du planning — préréservez un triplet Libre pour le mettre de côté sans lui assigner de candidat, ou libérez une pré-réservation.
        </p>
        <div className="flex items-center gap-2 ml-auto">
          {dates.length > 0 && (
            <select
              value={filterDate}
              onChange={(e) => setFilterDate(e.target.value)}
              className="px-3 py-1.5 rounded-lg border bg-white text-sm focus:outline-none focus:ring-2 focus:ring-black/10"
            >
              <option value="">Toutes les dates</option>
              {dates.map((d) => <option key={d} value={d}>{formatDate(d)}</option>)}
            </select>
          )}
          <select
            value={filterEtat}
            onChange={(e) => setFilterEtat(e.target.value)}
            className="px-3 py-1.5 rounded-lg border bg-white text-sm focus:outline-none focus:ring-2 focus:ring-black/10"
          >
            <option value="">Tous les états</option>
            {Object.entries(TRIPLET_ETAT).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
          <Btn label="Exporter (Excel / CSV)" icon={Download} small variant="ghost" onClick={exporter} disabled={filtered.length === 0} />
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-black/5 px-4 py-3 grid gap-1.5 sm:grid-cols-2">
        {Object.entries(TRIPLET_ETAT).map(([k, v]) => {
          const nb = triplets.filter((t) => (!filterDate || t.date === filterDate) && t.type_slot === k).length;
          return (
            <div key={k} className="flex items-start gap-2 text-xs text-gray-800 leading-snug">
              <span className={`shrink-0 text-[11px] px-2 py-0.5 rounded-full font-semibold border ${v.cls}`}>
                {v.label} · {nb}
              </span>
              <span className="pt-0.5">{TRIPLET_ETAT_AIDE[k]}</span>
            </div>
          );
        })}
      </div>

      {selection.size > 0 && (
        <div className="sticky top-0 z-20 flex flex-wrap items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 shadow-sm">
          <span className="text-sm font-semibold text-gray-900">{selection.size} triplet(s) libre(s) sélectionné(s)</span>
          <button
            onClick={prereserverSelection}
            disabled={busy !== null}
            className="text-xs px-3 py-1.5 rounded-lg font-medium text-white hover:opacity-90 transition disabled:opacity-50"
            style={{ backgroundColor: RED }}
          >
            {busy === "selection" ? "…" : "Préréserver la sélection"}
          </button>
          <button
            onClick={() => setSelection(new Set())}
            disabled={busy !== null}
            className="text-xs px-3 py-1.5 rounded-lg font-medium border border-black/15 bg-white text-gray-900 hover:bg-black/[0.03] transition disabled:opacity-50"
          >
            Tout désélectionner
          </button>
        </div>
      )}

      {filtered.length === 0 ? (
        <Empty message="Aucun triplet" sub="Aucun créneau généré pour cette date, ou filtre trop restrictif." />
      ) : (
        [...byDate.entries()].map(([date, trips]) => {
          const libresDuJour = trips.filter((t) => t.type_slot === "LIBRE").map(tripletKey);
          const tousCoches = libresDuJour.length > 0 && libresDuJour.every((k) => selection.has(k));
          return (
          <div key={date} className="bg-white rounded-2xl border border-black/5 shadow-sm overflow-hidden">
            <div className="px-4 py-2.5 bg-black/[0.02] border-b border-black/5 flex flex-wrap items-center gap-2">
              {libresDuJour.length > 0 && (
                <input
                  type="checkbox"
                  checked={tousCoches}
                  onChange={(e) => basculerSelection(libresDuJour, e.target.checked)}
                  title="Sélectionner tous les triplets libres affichés de cette journée"
                  className="cursor-pointer"
                />
              )}
              <span className="text-xs font-semibold text-gray-800">{formatDate(date)}</span>
              <span className="text-xs text-gray-700">{trips.length} triplet(s)</span>
              {aDesPrereservees(date) && (
                <button
                  onClick={() => ouvrirJournee(date)}
                  disabled={busy !== null}
                  className="ml-auto text-xs px-3 py-1.5 rounded-lg font-medium border border-black/15 bg-white text-gray-900 hover:bg-black/[0.03] transition disabled:opacity-50"
                >
                  {busy === `jour|${date}` ? "…" : "Ouvrir la journée aux inscriptions"}
                </button>
              )}
            </div>
            <div className="divide-y divide-black/5">
              {[...trips]
                .sort(ordreTriplet)
                .map((t) => {
                  const key = tripletKey(t);
                  const etat = TRIPLET_ETAT[t.type_slot] ?? TRIPLET_ETAT.INCOMPLET;
                  const editable = t.type_slot === "LIBRE" || t.type_slot === "PRERESERVEE";
                  const showCandidat = (t.type_slot === "ATTRIBUEE" || t.type_slot === "INCOMPLET") && t.candidat_nom;
                  return (
                    <div key={key} className="px-4 py-2.5">
                      <div className="flex items-center gap-4">
                        {libresDuJour.length > 0 && (
                          <span className="w-4 shrink-0">
                            {t.type_slot === "LIBRE" && (
                              <input
                                type="checkbox"
                                checked={selection.has(key)}
                                onChange={(e) => basculerSelection([key], e.target.checked)}
                                title="Sélectionner pour préréserver plusieurs triplets d'un coup"
                                className="cursor-pointer"
                              />
                            )}
                          </span>
                        )}
                        {trips.some((x) => x.numero != null) && (
                          <span className="text-xs font-semibold text-gray-900 w-9" title="Numéro du triplet dans la matrice de la journée type">
                            {t.numero != null ? `T${t.numero}` : ""}
                          </span>
                        )}
                        <span className="font-mono text-sm text-gray-900 w-14">{t.heure_debut}</span>
                        <div className="flex-1 flex flex-wrap gap-2">
                          {t.epreuves.map((e) => (
                            <span
                              key={e.id}
                              title={e.statut === "MANQUANTE" ? "Aucune épreuve à cet horaire dans le planning" : e.statut}
                              className={`text-xs px-2 py-0.5 rounded-full border ${EPREUVE_STATUT_CLS[e.statut ?? ""] ?? "bg-black/[0.03] border-black/10 text-gray-800"}`}
                            >
                              {e.statut === "MANQUANTE" && "✗ "}{e.matiere} <span className="opacity-60">{e.heure_debut}</span>
                            </span>
                          ))}
                        </div>
                        {showCandidat && (
                          <LienCandidat
                            planningId={planningId}
                            candidatId={t.candidat_id}
                            nomComplet={`${t.candidat_nom} ${t.candidat_prenom ?? ""}`.trim()}
                            className="text-xs text-gray-800 font-medium w-40 truncate"
                          >
                            {t.candidat_nom} {t.candidat_prenom}
                          </LienCandidat>
                        )}
                        <span className={`text-[11px] px-2 py-0.5 rounded-full font-semibold border ${etat.cls}`}>
                          {etat.label}
                        </span>
                        {!!t.manques_publication?.length && (
                          <span className="text-[11px] px-2 py-0.5 rounded-full font-semibold border border-orange-300 bg-orange-50 text-orange-800">
                            Non visible candidats
                          </span>
                        )}
                        {editable && (
                          <button
                            onClick={() => toggle(t)}
                            disabled={busy === key}
                            className={`text-xs px-3 py-1.5 rounded-lg font-medium transition disabled:opacity-50 ${
                              t.type_slot === "LIBRE" ? "text-white hover:opacity-90" : "border border-black/15 text-gray-800 hover:bg-black/[0.03]"
                            }`}
                            style={t.type_slot === "LIBRE" ? { backgroundColor: RED } : undefined}
                          >
                            {busy === key ? "…" : t.type_slot === "LIBRE" ? "Préréserver" : "Libérer"}
                          </button>
                        )}
                      </div>
                      {t.motif && (
                        <p className={`text-xs mt-1.5 pl-[4.5rem] pr-2 leading-snug ${
                          t.type_slot === "INCOMPLET" ? "text-red-600/80" : t.type_slot === "INDISPONIBLE" ? "text-gray-800" : "text-gray-700"
                        }`}>
                          {t.motif}
                        </p>
                      )}
                      {!!t.manques_publication?.length && (
                        <ul className="mt-1 pl-[4.5rem] pr-2 space-y-0.5">
                          {t.manques_publication.map((m) => (
                            <li key={m} className="text-[11px] leading-snug text-orange-800">
                              ✗ Manque <LigneManque ligne={m} planningId={planningId} date={t.date} />
                            </li>
                          ))}
                        </ul>
                      )}
                      {t.details && t.details.length > 0 && (
                        <details className="mt-1 pl-[4.5rem] pr-2" open={t.type_slot === "INCOMPLET" || t.type_slot === "INDISPONIBLE"}>
                          <summary className="text-[11px] text-gray-700 cursor-pointer select-none hover:text-black">
                            Détail par épreuve
                          </summary>
                          <ul className="mt-1 space-y-0.5">
                            {t.details.map((d, i) => (
                              <li
                                key={i}
                                className={`text-[11px] leading-snug ${d.startsWith("✗") ? "text-red-600/80" : "text-gray-800"}`}
                              >
                                {d.startsWith("✗") || d.startsWith("✓") ? d : `• ${d}`}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
          );
        })
      )}
    </div>
  );
}

// ── Carte demi-journée (vue créneaux) ─────────────────────────────────────────

function DemiJourneeCard({
  dj,
  planningId,
  date,
  epreuvesJour,
  onRegen,
  onRefresh,
}: {
  dj: DemiJournee;
  planningId: number;
  date: string;
  epreuvesJour: Epreuve[];
  onRegen: () => void;
  onRefresh: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const allerAffecter = React.useContext(NavAffectationContext);
  const [panneau, setPanneau] = useState<"ajout" | "suppression" | null>(null);
  const [modeles, setModeles] = useState<TripletDisponible[] | null>(null);
  const [modeleKey, setModeleKey] = useState("");
  const [adding, setAdding] = useState(false);

  // « + Triplet » : on ne crée jamais une épreuve isolée — une épreuve à une heure nouvelle
  // changerait la liste des heures de la journée, donc toute la rotation des triplets. On
  // duplique un triplet existant (salle parallèle) : mêmes matières, mêmes heures.
  const debutDj = hm(dj.heure_debut), finDj = hm(dj.heure_fin);
  const compo = (t: TripletDisponible) => t.epreuves.map((e) => `${e.matiere} ${e.heure_debut}`).join(" · ");
  // « Supprimer un triplet » : seulement si chacune de ses (matière, heure) a une épreuve en
  // parallèle libre et sans candidat — le serveur retire cette copie, l'heure reste occupée.
  const supprimable = (t: TripletDisponible) => t.epreuves.every((te) => {
    const par = epreuvesJour.filter((e) => e.matiere === te.matiere && hm(e.heure_debut) === te.heure_debut);
    return par.length >= 2 && par.some((e) => e.statut === "LIBRE" && e.candidat_id == null);
  });
  const ouvrir = async (mode: "ajout" | "suppression") => {
    if (panneau === mode) { setPanneau(null); return; }
    setPanneau(mode);
    setModeles(null);
    try {
      const ts = await get<TripletDisponible[]>(`gestion-candidats/${planningId}/triplets?tous=1`);
      // Triplets réels (pas INCOMPLET) commençant dans cette demi-journée, une fois par composition
      const vus = new Set<string>();
      const liste = ts
        .filter((t) => t.date === date && t.type_slot !== "INCOMPLET" && t.epreuves.every((e) => e.id > 0))
        .filter((t) => t.heure_debut >= debutDj && t.heure_debut < finDj)
        .filter((t) => mode === "ajout" || supprimable(t))
        .filter((t) => { const k = compo(t); if (vus.has(k)) return false; vus.add(k); return true; })
        .sort((a, b) => a.heure_debut.localeCompare(b.heure_debut) || compo(a).localeCompare(compo(b), "fr"));
      setModeles(liste);
      setModeleKey(liste[0] ? compo(liste[0]) : "");
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : String(e));
      setModeles([]);
    }
  };

  const handleAddTriplet = async () => {
    const modele = modeles?.find((t) => compo(t) === modeleKey);
    if (!modele) return;
    setAdding(true);
    try {
      await post(`epreuves/dupliquer-triplet`, { epreuve_ids: modele.epreuves.map((e) => e.id) });
      toast.success("Triplet ajouté — attribuez-lui des salles d'examen différentes");
      setPanneau(null);
      onRefresh();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setAdding(false);
    }
  };

  const handleDeleteTriplet = async () => {
    const modele = modeles?.find((t) => compo(t) === modeleKey);
    if (!modele) return;
    if (!await confirm(`Supprimer un triplet en parallèle « ${compo(modele)} » ?`, { confirmLabel: "Supprimer", danger: true })) return;
    setAdding(true);
    try {
      await post(`epreuves/supprimer-triplet`, { epreuve_ids: modele.epreuves.map((e) => e.id) });
      toast.success("Triplet supprimé");
      setPanneau(null);
      onRefresh();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setAdding(false);
    }
  };

  // ── Construction de la vue matricielle triplets ──────────────────────────────
  // Grouper les épreuves par heure_debut (= un créneau = une ligne)
  const slotMap = new Map<string, Epreuve[]>();
  for (const ep of dj.epreuves) {
    const key = hm(ep.heure_debut);
    if (!slotMap.has(key)) slotMap.set(key, []);
    slotMap.get(key)!.push(ep);
  }
  const slots = [...slotMap.entries()].sort(([a], [b]) => a.localeCompare(b));

  // Matières présentes dans cette demi-journée, triées
  const djMatieres = [...new Set(dj.epreuves.map(e => e.matiere))].sort();

  // Une ligne = un CRÉNEAU HORAIRE (toutes les matières qui commencent à cette heure),
  // pas un triplet : le triplet d'un candidat combine des épreuves à des heures
  // différentes (rotation) — voir l'onglet « Association triplets ».

  const isMatin = dj.type === "MATIN";
  const accentColor = isMatin ? "#B45309" : "#4338CA";

  return (
    // overflow-clip (et non hidden / auto) : l'en-tête Horaire / matières reste figé en haut
    // de la page au défilement ; un conteneur qui défile lui-même l'en empêcherait
    <div className="rounded-xl border bg-white shadow-sm overflow-clip">
      {/* En-tête */}
      <div className="flex items-center justify-between px-4 py-3 border-b" style={{ backgroundColor: "#F5F5F5", borderLeftWidth: 4, borderLeftColor: accentColor }}>
        <div className="flex items-center gap-2">
          <span className="font-semibold text-sm" style={{ color: accentColor }}>
            {isMatin ? "Matin" : "Après-midi"}
          </span>
          <span className="text-sm text-gray-900 tabular-nums">{hm(dj.heure_debut)} – {hm(dj.heure_fin)}</span>
          {slots.length > 0 && (
            <span className="text-xs text-gray-800">
              · {slots.length} créneau{slots.length > 1 ? "x" : ""} · {dj.epreuves.length} épreuve{dj.epreuves.length > 1 ? "s" : ""}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Btn label="+ Triplet" icon={Plus} onClick={() => ouvrir("ajout")} small variant="ghost" />
          <Btn label="Supprimer un triplet" icon={Trash2} onClick={() => ouvrir("suppression")} small variant="ghost" />
          <Btn label="Régénérer" icon={RefreshCw} onClick={onRegen} small variant="ghost" />
        </div>
      </div>

      {/* Matrice créneaux × matières */}
      {dj.epreuves.length === 0 ? (
        <p className="px-4 py-5 text-sm text-gray-800 text-center">Aucune épreuve</p>
      ) : (
        // Petits écrans : défilement horizontal (l'en-tête n'y est pas figé) ; à partir de md,
        // la matrice tient dans la largeur et l'en-tête reste visible en descendant
        <div className="overflow-x-auto md:overflow-x-clip">
          <table className="w-full text-sm border-collapse">
            <thead className="sticky top-0 z-10">
              {/* Remplissage neutre ; matin / après-midi restent distingués par le liseré et le texte.
                  Trait sous l'en-tête en ombre : la bordure d'une cellule figée disparaît au défilement */}
              <tr style={{ backgroundColor: "#FAFAFA" }}>
                <th className="px-3 py-2 text-left font-semibold text-gray-900 whitespace-nowrap" style={{ backgroundColor: "#FAFAFA", boxShadow: "inset 0 -1px 0 rgba(0,0,0,0.10)" }}>Horaire</th>
                {djMatieres.map(m => (
                  <th key={m} className="px-3 py-2 text-center font-semibold whitespace-nowrap" style={{ color: accentColor, backgroundColor: "#FAFAFA", boxShadow: "inset 0 -1px 0 rgba(0,0,0,0.10)" }}>{m}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {slots.map(([slot, epreuves]) => {
                const ref = epreuves.find(e => e.preparation_minutes) ?? epreuves[0];
                const prepa = ref ? heurePrepa(ref.heure_debut, ref.preparation_minutes) : null;
                const finExam = ref?.heure_fin ? hm(ref.heure_fin) : "—";
                return (
                  <tr key={slot} className="border-b border-black/5 last:border-0 hover:bg-black/[0.012] align-top">
                    {/* Horaire : prépa · début – fin */}
                    <td className="px-3 py-2 whitespace-nowrap tabular-nums">
                      {prepa && <div className="text-gray-800">Prépa {prepa}</div>}
                      <div className="text-gray-900 font-semibold">{slot} – {finExam}</div>
                    </td>
                    {/* Cellules par matière — toutes les salles en parallèle (dédoublement) */}
                    {djMatieres.map(matiere => {
                      const eps = epreuves.filter(e => e.matiere === matiere);
                      if (eps.length === 0) return (
                        <td key={matiere} className="px-2 py-1.5 text-center">
                          <span className="text-gray-700">—</span>
                        </td>
                      );
                      return (
                        <td key={matiere} className="px-2 py-1.5 space-y-1">
                          {eps.map(ep => (
                            <div key={ep.id} className={`rounded-lg border px-2 py-1.5 text-center min-h-[38px] flex flex-col items-center justify-center gap-0.5 ${statutEpreuveCls(ep.statut)}`}>
                              {ep.candidat_nom ? (
                                <LienCandidat
                                  planningId={planningId}
                                  candidatId={ep.candidat_id}
                                  nomComplet={`${ep.candidat_nom} ${ep.candidat_prenom ?? ""}`.trim()}
                                  className="text-base font-bold leading-tight truncate max-w-[200px] block"
                                >
                                  {ep.candidat_nom} {ep.candidat_prenom?.charAt(0)}.
                                </LienCandidat>
                              ) : null}
                              <span className="text-sm font-semibold">{EPREUVE_STATUT_LABEL[ep.statut] ?? ep.statut}</span>
                              {/* Pointage du surveillant le jour J (l'absence est déjà le statut) */}
                              {ep.candidat_id && ep.statut !== "ABSENT" && ep.presence_le && (
                                <span className="text-sm font-semibold text-green-800" title="Pointé présent par le surveillant">
                                  ✓ Présent {new Date(ep.presence_le).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" })}
                                </span>
                              )}
                              {ep.incident && (
                                <span
                                  className="text-sm font-semibold text-amber-800 cursor-help"
                                  title={`Incident signalé${ep.incident_par ? ` par ${ep.incident_par}` : ""} : ${ep.incident}`}
                                >
                                  ⚠ Incident
                                </span>
                              )}
                              <span className="text-sm">
                                {ep.salle_intitule ? <>Salle {ep.salle_intitule}</> : <span className="italic">Salle non assignée</span>}
                              </span>
                              {/* Examinateur(s) : ouvre Examinateurs > Affectation filtrée sur ce créneau */}
                              {(() => {
                                const noms = [nomCourt(ep.examinateur_nom, ep.examinateur_prenom), nomCourt(ep.examinateur2_nom, ep.examinateur2_prenom)].filter(Boolean).join(" / ");
                                return (
                                  <button
                                    type="button"
                                    onClick={() => allerAffecter({
                                      manque: "examinateur", planningId, date, matiere: ep.matiere, heure: hm(ep.heure_debut),
                                      affectee: !!ep.examinateur_id,
                                    })}
                                    title={noms
                                      ? `Examinateur : ${noms} — ouvrir Examinateurs > Affectation sur ce créneau`
                                      : "Aucun examinateur : ouvrir Examinateurs > Affectation pour en affecter un"}
                                    className="inline-flex items-center gap-1 max-w-[200px] text-sm hover:opacity-80"
                                  >
                                    <GraduationCap className="h-4 w-4 shrink-0" />
                                    <span className={`truncate underline decoration-dotted underline-offset-2 ${noms ? "font-medium" : "italic"}`}>
                                      {noms || "Aucun examinateur"}
                                    </span>
                                  </button>
                                );
                              })()}
                              {/* Surveillant(s) : ouvre Salles & surveillants filtré sur ce créneau */}
                              {(() => {
                                const noms = [nomCourt(ep.surveillant_nom, ep.surveillant_prenom), nomCourt(ep.surveillant2_nom, ep.surveillant2_prenom)].filter(Boolean).join(" / ");
                                return (
                                  <button
                                    type="button"
                                    onClick={() => allerAffecter({
                                      manque: "surveillant", planningId, date, matiere: ep.matiere, heure: hm(ep.heure_debut),
                                      affectee: !!ep.surveillant_id,
                                    })}
                                    title={noms
                                      ? `Surveillant : ${noms} — ouvrir Salles & surveillants sur ce créneau`
                                      : "Aucun surveillant : ouvrir Salles & surveillants pour en affecter un"}
                                    className="inline-flex items-center gap-1 max-w-[200px] text-sm hover:opacity-80"
                                  >
                                    <Eye className="h-4 w-4 shrink-0" />
                                    <span className={`truncate underline decoration-dotted underline-offset-2 ${noms ? "font-medium" : "italic"}`}>
                                      {noms || "Aucun surveillant"}
                                    </span>
                                  </button>
                                );
                              })()}
                              {/* Planche : ouvre Planches > Assignation filtrée sur ce créneau */}
                              <button
                                type="button"
                                onClick={() => allerAffecter({
                                  manque: "planche", planningId, date, matiere: ep.matiere, heure: hm(ep.heure_debut),
                                  planche: ep.planche_nom ?? undefined,
                                })}
                                title={ep.planche_nom
                                  ? `Planche « ${ep.planche_nom} » : ouvrir Planches > Assignation sur ce créneau`
                                  : "Aucune planche : ouvrir Planches > Assignation pour en assigner une"}
                                className="flex flex-col items-center gap-0.5 max-w-[200px] text-sm [&>span]:text-sm hover:opacity-80"
                              >
                                {ep.planche_id ? (
                                  // Code seul : le titre de la planche s'affiche au survol
                                  <PastilleCodePlanche
                                    id={ep.planche_id}
                                    nom={ep.planche_nom}
                                    couleur={ep.planche_couleur ?? couleurPlancheAuto(ep.planche_id)}
                                  />
                                ) : (
                                  <span className="inline-flex items-center gap-1 italic underline decoration-dotted underline-offset-2">
                                    <FileText className="h-4 w-4 shrink-0" /> Aucune planche
                                  </span>
                                )}
                              </button>
                            </div>
                          ))}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Panneau ajout / suppression d'un triplet en parallèle */}
      {panneau && (
        <div className="px-4 py-3 border-t bg-gray-50/60 space-y-2">
          <p className="text-xs font-semibold text-gray-900">
            {panneau === "ajout" ? "Nouveau triplet en parallèle" : "Supprimer un triplet en parallèle"}
          </p>
          {modeles === null ? (
            <Spinner />
          ) : modeles.length === 0 ? (
            <p className="text-xs text-gray-800">
              {panneau === "ajout"
                ? "Aucun triplet ne commence dans cette demi-journée : utilisez « Régénérer » ou un gabarit."
                : "Aucun triplet en parallèle libre à supprimer dans cette demi-journée."}
            </p>
          ) : (
            <>
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={modeleKey}
                  onChange={(e) => setModeleKey(e.target.value)}
                  className="text-sm border rounded-lg px-2 py-1.5 bg-white text-gray-900 focus:outline-none focus:ring-1 focus:ring-gray-300"
                >
                  {modeles.map((t) => <option key={compo(t)} value={compo(t)}>{compo(t)}</option>)}
                </select>
                <button
                  onClick={panneau === "ajout" ? handleAddTriplet : handleDeleteTriplet}
                  disabled={adding || !modeleKey}
                  className="text-xs font-semibold px-3 py-1.5 rounded-lg text-white bg-[#C62828] hover:bg-[#B71C1C] disabled:opacity-40 flex items-center gap-1.5"
                >
                  {adding && <Loader2 className="h-3 w-3 animate-spin" />}
                  {panneau === "ajout" ? "Créer" : "Supprimer"}
                </button>
                <button onClick={() => setPanneau(null)} className="text-xs text-gray-700 hover:text-black">
                  Annuler
                </button>
              </div>
              <p className="text-xs text-gray-800">
                {panneau === "ajout" ? (
                  <>Crée une épreuve libre par matière, aux mêmes heures que le triplet choisi : les heures de la journée
                  ne changent pas, donc les autres triplets restent identiques. Pensez ensuite à attribuer des salles
                  d&apos;examen différentes de celles du triplet d&apos;origine.</>
                ) : (
                  <>Retire, pour chaque matière, l&apos;épreuve en parallèle la plus récente (libre, sans candidat ni
                  planche). Il reste toujours au moins une épreuve à chaque heure : les autres triplets ne changent pas.</>
                )}
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function RegenForm({
  demiJourneeId,
  onSuccess,
}: {
  demiJourneeId: number;
  onSuccess: () => void;
}) {
  const toast = useToast();
  const [form, setForm] = useState({
    matieres: "",
    duree_minutes: 30,
    pause_minutes: 5,
    statut_initial: "CREE",
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));

  const submit = async () => {
    setLoading(true);
    setError("");
    try {
      const matieres = form.matieres
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean);
      if (!matieres.length) throw new Error("Au moins une matière requise");
      const res = await post<any>(`demi-journees/${demiJourneeId}/generate`, {
        matieres,
        duree_minutes: form.duree_minutes,
        pause_minutes: form.pause_minutes,
        statut_initial: form.statut_initial,
      });
      onSuccess();
      toast.success(`${res.epreuves_created} épreuve(s) générée(s)`);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <Field label="Matières (séparées par virgules)">
        <Input
          value={form.matieres}
          onChange={(e) => set("matieres", e.target.value)}
          placeholder="Maths, Anglais, Français"
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Durée (min)">
          <Input
            type="number"
            value={form.duree_minutes}
            onChange={(e) => set("duree_minutes", Number(e.target.value))}
            min={5}
            max={240}
          />
        </Field>
        <Field label="Pause (min)">
          <Input
            type="number"
            value={form.pause_minutes}
            onChange={(e) => set("pause_minutes", Number(e.target.value))}
            min={0}
            max={120}
          />
        </Field>
      </div>
      <Field label="Statut initial">
        <Select
          value={form.statut_initial}
          onChange={(e) => set("statut_initial", e.target.value)}
        >
          <option value="CREE">CREE</option>
          <option value="LIBRE">LIBRE</option>
        </Select>
      </Field>
      <ErrorMsg msg={error} />
      <Btn
        label={loading ? "Génération…" : "Régénérer"}
        icon={RefreshCw}
        onClick={submit}
        disabled={loading || !form.matieres}
      />
    </div>
  );
}
