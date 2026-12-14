"use client";

import { contientMots } from "../../rechercheTexte";
import { Fragment, useState, useEffect, useCallback, useRef, useContext } from "react";
import { useToast, useConfirm } from "../Toast";
import {
  Plus,
  Trash2,
  X,
  Loader2,
  Download,
  Upload,
  GraduationCap,
  CheckCircle2,
  Send,
  AlertTriangle,
  UserCog, ChevronDown,
} from "lucide-react";
import {
  BandeauTripletsSansNumero,
  Btn,
  EpreuveFlat,
  ErrorMsg,
  EtablissementItem,
  Examinateur,
  Field,
  ImportExcelModal,
  Input,
  IntentionAffectation,
  MatiereItem,
  Modal,
  NavFicheCandidatContext,
  Planning,
  Select,
  Spinner,
  StatutBadge,
  debutPrepa,
  del,
  detailPrepa,
  formatDate,
  get,
  intentions,
  memoriserPlanning,
  patch,
  planningMemorise,
  post,
  put,
  useFiltre,
  useIntentionAffectation,
  useMatieres,
  erreurChargement,
  ChargementListe,
  MenuLigne,
} from "./commun";
import { CredentialsModal, IdentifiantsGeneres } from "./identifiants";
import { RemplacerExaminateurModal } from "./remplacerExaminateur";

type Indisponibilite = {
  id: number;
  examinateur_id: number;
  debut: string;
  fin: string;
  commentaire: string | null;
};

// ── AffectationTab (examinateurs) ─────────────────────────────────────────────

type IndispoItem = { id: number; debut: string; fin: string };
// Épreuve où l'examinateur est déjà affecté dans un AUTRE planning (GET examinateurs/{id}/occupations)
type OccupationAilleurs = {
  id: number; date: string; heure_debut: string; heure_fin: string; matiere: string;
  salle_intitule: string | null; planning_id: number; planning_nom: string | null;
};

function AffectationTab({ planningId, examinateurs, filtresInitiaux, onOuvrirExaminateur }: {
  planningId: number;
  examinateurs: Examinateur[];
  // Arrivée depuis un lien « manque examinateur » : créneau visé, sans examinateur
  filtresInitiaux?: IntentionAffectation | null;
  // Clic sur le nom d'un examinateur : ouvre sa fiche (onglet Fiche)
  onOuvrirExaminateur?: (id: number) => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  // Clic sur le nom d'un candidat : Candidats > Liste, fenêtre latérale du candidat
  const ouvrirFicheCandidat = useContext(NavFicheCandidatContext);
  const lienNom = "decoration-dotted underline-offset-2 hover:underline text-left";
  const [epreuves, setEpreuves] = useState<EpreuveFlat[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedExId, setSelectedExId] = useState<number | "">("");
  // Fourchette de dates (du … au …, bornes incluses ; "" = pas de borne)
  const [filterDateDu, setFilterDateDu] = useFiltre("affectation:dateDu", filtresInitiaux?.date ?? "", planningId, !!filtresInitiaux);
  const [filterDateAu, setFilterDateAu] = useFiltre("affectation:dateAu", filtresInitiaux?.date ?? "", planningId, !!filtresInitiaux);
  const filterDate = filterDateDu || filterDateAu;
  const setFilterDate = (d: string) => { setFilterDateDu(d); setFilterDateAu(d); };
  const [filterMatiere, setFilterMatiere] = useFiltre("affectation:matiere", filtresInitiaux?.matiere ?? "", planningId, !!filtresInitiaux);
  const [filterSession, setFilterSession] = useFiltre<"" | "MATIN" | "APRES_MIDI">("affectation:session", "", planningId, !!filtresInitiaux);
  const [filterHeure, setFilterHeure] = useFiltre("affectation:heure", filtresInitiaux?.heure ?? "", planningId, !!filtresInitiaux);
  // "" = tous, "__sans" = épreuves sans numéro de matrice, sinon « T5 »
  const [filterTriplet, setFilterTriplet] = useFiltre("affectation:triplet", "", planningId, !!filtresInitiaux);
  // Salle d'examen : "" = toutes, "__sans" = sans salle, sinon l'intitulé
  const [filterSalle, setFilterSalle] = useFiltre("affectation:salle", "", planningId, !!filtresInitiaux);
  const [filterEtat, setFilterEtat] = useFiltre<"" | "sans" | "avec" | "lui">("affectation:etat", filtresInitiaux ? (filtresInitiaux.affectee ? "avec" : "sans") : "", planningId, !!filtresInitiaux);
  // 2ᵉ examinateur : "" = tous, "__avec" / "__sans", ou l'id d'un examinateur précis
  const [filterEx2, setFilterEx2] = useFiltre("affectation:ex2", "", planningId, !!filtresInitiaux);
  // Dédoublement : "" = tous, "__doublons" / "__simples", ou le rang du jury ("1", "2"…)
  const [filterDoublon, setFilterDoublon] = useFiltre("affectation:doublons", "", planningId, !!filtresInitiaux);
  const [plusDeFiltres, setPlusDeFiltres] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [assigning, setAssigning] = useState(false);
  const [deassigning, setDeassigning] = useState<number | null>(null);
  const [indispos, setIndispos] = useState<IndispoItem[]>([]);
  // Ses affectations dans les autres plannings : le serveur refuse aussi ces chevauchements
  const [ailleurs, setAilleurs] = useState<OccupationAilleurs[]>([]);
  const [conflicts, setConflicts] = useState<{ epreuve_id: number; reason: string; date: string; heure: string }[]>([]);

  const selectedEx = examinateurs.find((e) => e.id === selectedExId) ?? null;
  // « Remplacer l'examinateur » : fenêtre ouverte (journée proposée en premier)
  const [remplacement, setRemplacement] = useState<string | null>(null);

  // Load all epreuves when planning changes
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await get<EpreuveFlat[]>(`plannings/${planningId}/epreuves`);
      setEpreuves(data);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [planningId]);

  useEffect(() => { load(); }, [load]);

  // Load indisponibilités when examiner changes
  useEffect(() => {
    if (!selectedExId) { setIndispos([]); return; }
    get<IndispoItem[]>(`examinateurs/${selectedExId}/indisponibilites`)
      .then(setIndispos)
      .catch(() => setIndispos([]));
    setSelected(new Set());
    setConflicts([]);
  }, [selectedExId]);
  useEffect(() => {
    if (!selectedExId) { setAilleurs([]); return; }
    get<OccupationAilleurs[]>(`examinateurs/${selectedExId}/occupations?hors_planning=${planningId}`)
      .then(setAilleurs)
      .catch(() => setAilleurs([]));
  }, [selectedExId, planningId]);

  // Check if a slot overlaps with any indisponibilité
  function isIndispo(ep: EpreuveFlat): boolean {
    if (!indispos.length) return false;
    const start = new Date(`${ep.date}T${ep.heure_debut}`);
    const end = new Date(`${ep.date}T${ep.heure_fin}`);
    return indispos.some((ind) => start < new Date(ind.fin) && end > new Date(ind.debut));
  }

  // Un examinateur ne peut pas être dans deux salles à la fois : un créneau qui chevauche
  // une épreuve où il est déjà affecté (ou un créneau déjà coché) n'est pas proposé
  const chevauche = (a: EpreuveFlat, b: EpreuveFlat) =>
    a.date === b.date && a.heure_debut.slice(0, 5) < b.heure_fin.slice(0, 5) && b.heure_debut.slice(0, 5) < a.heure_fin.slice(0, 5);
  const estAffecteA = (e: EpreuveFlat) =>
    selectedExId !== "" && (e.examinateur_id === selectedExId || e.examinateur2_id === selectedExId);
  function dejaOccupe(ep: EpreuveFlat): { matiere: string; heure_debut: string; heure_fin: string; salle_intitule?: string | null; planning_nom?: string | null } | null {
    if (selectedExId === "" || estAffecteA(ep)) return null;
    return epreuves.find((o) => o.id !== ep.id && estAffecteA(o) && chevauche(o, ep))
      // … ou dans un autre planning, le même jour
      ?? ailleurs.find((o) => o.date === ep.date
        && o.heure_debut < ep.heure_fin.slice(0, 5) && ep.heure_debut.slice(0, 5) < o.heure_fin)
      ?? null;
  }
  function chevaucheSelection(ep: EpreuveFlat): boolean {
    // Sans examinateur choisi, la sélection sert à retirer : pas de contrainte d'horaire
    if (selectedExId === "" || selected.has(ep.id)) return false;
    return epreuves.some((o) => o.id !== ep.id && selected.has(o.id) && chevauche(o, ep));
  }
  // Raison pour laquelle le créneau ne peut pas être coché (null = possible)
  function blocage(ep: EpreuveFlat): { court: string; detail: string } | null {
    if (isIndispo(ep)) return { court: "Indisponible", detail: "Indisponibilité de l'examinateur" };
    const autre = dejaOccupe(ep);
    if (autre) {
      return {
        // L'épreuve qui bloque, visible sans survoler : matière, horaire, salle (et planning)
        court: `Déjà pris : ${autre.matiere} ${autre.heure_debut.slice(0, 5)}–${autre.heure_fin.slice(0, 5)}${autre.salle_intitule ? ` · salle ${autre.salle_intitule}` : ""}${autre.planning_nom ? ` (${autre.planning_nom})` : ""}`,
        detail: `Déjà examinateur à cette heure : ${autre.matiere} ${autre.heure_debut.slice(0, 5)}–${autre.heure_fin.slice(0, 5)}${autre.salle_intitule ? `, salle ${autre.salle_intitule}` : ""}${autre.planning_nom ? ` — planning « ${autre.planning_nom} »` : ""}`,
      };
    }
    if (chevaucheSelection(ep)) {
      return { court: "Même horaire qu'un créneau coché", detail: "Un créneau coché a lieu au même moment (autre salle)" };
    }
    return null;
  }

  // Filter epreuves
  const matieres = selectedEx
    ? selectedEx.matieres
    : Array.from(new Set(epreuves.map((e) => e.matiere))).sort();

  // Dédoublement de jury : plusieurs épreuves sur le même créneau (date, matière, heure).
  // Rang #1, #2… calculé sur tout le planning, comme dans « Salles & surveillants » :
  // le même jury porte le même numéro sur les deux écrans, quels que soient les filtres.
  const rangJury = new Map<number, number>();
  const tailleCreneau = new Map<string, number>();
  const cleCreneau = (e: EpreuveFlat) => `${e.date}||${e.matiere}||${e.heure_debut}`;
  for (const e of epreuves) {
    const n = (tailleCreneau.get(cleCreneau(e)) ?? 0) + 1;
    tailleCreneau.set(cleCreneau(e), n);
    rangJury.set(e.id, n);
  }
  const estDoublon = (e: EpreuveFlat) => (tailleCreneau.get(cleCreneau(e)) ?? 1) > 1;
  const maxJurys = Math.max(1, ...Array.from(tailleCreneau.values()));

  const filtered = epreuves.filter((ep) => {
    if (filterDoublon === "__doublons" && !estDoublon(ep)) return false;
    if (filterDoublon === "__simples" && estDoublon(ep)) return false;
    if (filterDoublon && !filterDoublon.startsWith("__") && (!estDoublon(ep) || rangJury.get(ep.id) !== Number(filterDoublon))) return false;
    if (filterMatiere && ep.matiere !== filterMatiere) return false;
    if (filterDateDu && ep.date < filterDateDu) return false;
    if (filterDateAu && ep.date > filterDateAu) return false;
    if (filterSession && ep.demi_journee_type !== filterSession) return false;
    if (filterHeure && ep.heure_debut !== filterHeure) return false;
    if (filterTriplet === "__sans" && ep.triplet) return false;
    if (filterTriplet && filterTriplet !== "__sans" && ep.triplet !== filterTriplet) return false;
    if (filterSalle === "__sans" && ep.salle_intitule) return false;
    if (filterSalle && filterSalle !== "__sans" && ep.salle_intitule !== filterSalle) return false;
    const aExaminateur = ep.examinateur_id != null || ep.examinateur2_id != null;
    if (filterEtat === "sans" && aExaminateur) return false;
    if (filterEtat === "avec" && !aExaminateur) return false;
    if (filterEtat === "lui" && (selectedExId === "" || (ep.examinateur_id !== selectedExId && ep.examinateur2_id !== selectedExId))) return false;
    if (filterEx2 === "__avec" && ep.examinateur2_id == null) return false;
    if (filterEx2 === "__sans" && ep.examinateur2_id != null) return false;
    if (filterEx2 && !filterEx2.startsWith("__") && ep.examinateur2_id !== Number(filterEx2)) return false;
    // If examiner selected, only show their matières
    if (selectedEx && !selectedEx.matieres.includes(ep.matiere)) return false;
    return true;
  });

  const dates = Array.from(new Set(filtered.map((e) => e.date))).sort();
  const joursPlanning = Array.from(new Set(epreuves.map((e) => e.date))).sort();
  // Journées où l'examinateur choisi a encore des créneaux (aujourd'hui ou plus tard)
  const aujourdhuiIso = new Date().toLocaleDateString("sv-SE");
  const joursARemplacer = selectedExId === "" ? [] : Array.from(new Set(
    epreuves.filter((e) => e.date >= aujourdhuiIso && (e.examinateur_id === selectedExId || e.examinateur2_id === selectedExId)).map((e) => e.date),
  )).sort();
  const libJour = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });

  // ── Incohérences : examinateur sur deux épreuves en même temps ───────────────
  // Cherchées sur tout le planning, quels que soient les filtres (mêmes règles que l'encadré
  // de Salles & surveillants et que la cloche) ; une épreuve annulée ne compte pas
  const enMinutes = (h: string) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
  const incoherencesEx: { cle: string; date: string; texte: string }[] = [];
  const motifsEx = new Map<number, string>();
  {
    const parCle = new Map<string, { nom: string; eps: EpreuveFlat[] }>();
    for (const e of epreuves) {
      if (e.statut === "ANNULEE") continue;
      const membres = [
        e.examinateur_id ? { id: e.examinateur_id, nom: `${e.examinateur_nom ?? ""} ${e.examinateur_prenom ?? ""}`.trim() } : null,
        e.examinateur2_id ? { id: e.examinateur2_id, nom: `${e.examinateur2_nom ?? ""} ${e.examinateur2_prenom ?? ""}`.trim() } : null,
      ];
      for (const m of membres) {
        if (!m) continue;
        const k = `${e.date}||${m.id}`;
        const entree = parCle.get(k) ?? { nom: m.nom, eps: [] };
        if (!entree.eps.some((x) => x.id === e.id)) entree.eps.push(e);
        parCle.set(k, entree);
      }
    }
    for (const { nom, eps } of parCle.values()) {
      // Regroupe les épreuves qui se recouvrent (A recouvre B, B recouvre C → un seul groupe)
      const tries = [...eps].sort((a, b) => enMinutes(a.heure_debut) - enMinutes(b.heure_debut));
      const groupes: EpreuveFlat[][] = [];
      let courant: EpreuveFlat[] = [];
      let fin = -1;
      for (const e of tries) {
        if (courant.length && enMinutes(e.heure_debut) < fin) {
          courant.push(e);
          fin = Math.max(fin, enMinutes(e.heure_fin));
        } else {
          if (courant.length > 1) groupes.push(courant);
          courant = [e];
          fin = enMinutes(e.heure_fin);
        }
      }
      if (courant.length > 1) groupes.push(courant);
      for (const g of groupes) {
        const salleCommune = g.every((e) => e.salle_id != null && e.salle_id === g[0].salle_id) ? g[0].salle_intitule : null;
        incoherencesEx.push({
          cle: `${nom}-${g.map((e) => e.id).join(",")}`,
          date: g[0].date,
          texte: `${nom} sur ${g.length} épreuves en même temps${salleCommune ? `, dans la même salle ${salleCommune}` : ""} : `
            + g.map((e) => `${e.matiere} ${e.heure_debut.slice(0, 5)}–${e.heure_fin.slice(0, 5)} (${e.salle_intitule ? `salle ${e.salle_intitule}` : "sans salle"})`).join(" ; "),
        });
        for (const e of g) motifsEx.set(e.id, `Examinateur ${nom} sur plusieurs épreuves en même temps`);
      }
    }
    incoherencesEx.sort((a, b) => a.date.localeCompare(b.date));
  }
  const [toutesIncoherencesEx, setToutesIncoherencesEx] = useState(false);
  // Affiche la journée concernée, filtres vidés (les épreuves en cause sont en rouge)
  function voirIncoherenceEx(date: string) {
    setSelectedExId("");
    setFilterMatiere(""); setFilterSession(""); setFilterHeure(""); setFilterTriplet(""); setFilterSalle("");
    setFilterEtat(""); setFilterEx2(""); setFilterDoublon("");
    setFilterDate(date);
  }

  // Toggle slot in selection (skip indispos)
  function toggle(id: number, indispo: boolean) {
    if (indispo) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  // Cocher toute la journée : un seul créneau par horaire (les salles en parallèle au même
  // moment sont sautées) ; si des créneaux de la journée sont déjà cochés, on les décoche
  function toggleAll(ids: number[]) {
    // Sans examinateur choisi : tous les créneaux de la journée qui ont un examinateur (à retirer)
    if (selectedExId === "") {
      const avecEx = ids.filter((id) => { const ep = epreuves.find((e) => e.id === id); return !!ep && aUnExaminateur(ep); });
      const dejaCoches = avecEx.some((id) => selected.has(id));
      setSelected((prev) => {
        const next = new Set(prev);
        for (const id of avecEx) { if (dejaCoches) next.delete(id); else next.add(id); }
        return next;
      });
      return;
    }
    const candidats = ids
      .map((id) => epreuves.find((e) => e.id === id))
      .filter((ep): ep is EpreuveFlat => !!ep && !isIndispo(ep) && !dejaOccupe(ep));
    const dejaCoches = candidats.some((ep) => selected.has(ep.id));
    setSelected((prev) => {
      const next = new Set(prev);
      if (dejaCoches) { candidats.forEach((ep) => next.delete(ep.id)); return next; }
      for (const ep of candidats) {
        const conflit = epreuves.some((o) => o.id !== ep.id && next.has(o.id) && chevauche(o, ep));
        if (!conflit) next.add(ep.id);
      }
      return next;
    });
  }

  async function handleAssign() {
    if (!selectedExId || selected.size === 0) return;
    setAssigning(true);
    setConflicts([]);
    try {
      const res = await post<{ assigned: number[]; conflicts: typeof conflicts }>(
        `examinateurs/assign-bulk`,
        { examinateur_id: selectedExId, epreuve_ids: Array.from(selected) }
      );
      if (res.assigned.length > 0) {
        toast.success(`${res.assigned.length} créneau(x) affecté(s)`);
      }
      if (res.conflicts.length > 0) {
        setConflicts(res.conflicts);
        toast.warning(`${res.conflicts.length} conflit(s) détecté(s)`);
      }
      setSelected(new Set());
      await load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setAssigning(false);
    }
  }

  // Retrait groupé : l'examinateur choisi des créneaux cochés où il est affecté, ou, sans
  // examinateur choisi, tous les examinateurs des créneaux cochés
  const aUnExaminateur = (e: EpreuveFlat) => e.examinateur_id != null || e.examinateur2_id != null;
  const aRetirer = epreuves.filter((e) => selected.has(e.id) && (selectedExId === "" ? aUnExaminateur(e) : estAffecteA(e)));
  const [retrait, setRetrait] = useState(false);
  async function handleRetirer() {
    if (aRetirer.length === 0) return;
    const qui = selectedEx ? `${selectedEx.prenom} ${selectedEx.nom}` : "les examinateurs";
    const ok = await confirm(
      `Retirer ${qui} de ${aRetirer.length} créneau${aRetirer.length > 1 ? "x" : ""} ?`
        + (aRetirer.some((e) => e.candidat_id) ? " Certains créneaux ont déjà un candidat." : ""),
      { confirmLabel: "Retirer", danger: true },
    );
    if (!ok) return;
    setRetrait(true);
    try {
      const res = await post<{ retirees: number }>(`examinateurs/desaffecter-bulk`, {
        epreuve_ids: aRetirer.map((e) => e.id),
        examinateur_id: selectedExId === "" ? null : selectedExId,
      });
      toast.success(`${res.retirees} créneau${res.retirees > 1 ? "x" : ""} libéré${res.retirees > 1 ? "s" : ""}`);
      setSelected(new Set());
      await load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setRetrait(false);
    }
  }

  async function handleDeassign(epreuveId: number, slot: 1 | 2) {
    setDeassigning(epreuveId * 10 + slot);
    try {
      await post(`examinateurs/epreuves/${epreuveId}/assigner`, { examinateur_id: null, slot });
      await load();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setDeassigning(null);
    }
  }

  // « Tout sélectionner » de la fourchette de dates : mêmes règles que la case d'une journée
  const peutToutCocher = selectedExId === ""
    ? filtered.some(aUnExaminateur)
    : filtered.some((ep) => !isIndispo(ep) && !dejaOccupe(ep));
  const toutCoche = filtered.some((e) => selected.has(e.id));
  const assigned = filtered.filter((e) => e.examinateur_id !== null || e.examinateur2_id !== null).length;

  return (
    <div className="space-y-4">
      {remplacement && selectedEx && (
        <RemplacerExaminateurModal
          planningId={planningId}
          examinateur={selectedEx}
          dates={joursARemplacer}
          dateInitiale={remplacement}
          onClose={() => setRemplacement(null)}
          onFait={load}
        />
      )}
      <BandeauTripletsSansNumero planningId={planningId} epreuves={epreuves} onFait={load} />
      {/* Controls */}
      <div className="bg-white rounded-xl border shadow-sm p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-medium text-gray-800 mb-1">Examinateur</label>
            <select
              value={selectedExId}
              onChange={(e) => {
                setSelectedExId(e.target.value ? Number(e.target.value) : "");
                setFilterMatiere("");
                if (!e.target.value) setFilterEtat((f) => (f === "lui" ? "" : f));
              }}
              className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#C62828]/30"
            >
              <option value="">— Tous les examinateurs —</option>
              {examinateurs.map((ex) => (
                <option key={ex.id} value={ex.id}>
                  {ex.nom} {ex.prenom}{ex.matieres.length ? ` — ${ex.matieres.join(", ")}` : ""}
                </option>
              ))}
            </select>
            {selectedEx && joursARemplacer.length > 0 && (
              <button
                onClick={() => setRemplacement(
                  filterDateDu && joursARemplacer.includes(filterDateDu) ? filterDateDu : joursARemplacer[0],
                )}
                className="mt-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#C62828] hover:underline"
                title="Absence imprévue : réaffecter tous ses créneaux d'une journée à un examinateur libre de la même matière"
              >
                <UserCog className="h-3.5 w-3.5" />
                Remplacer l&apos;examinateur sur une journée…
              </button>
            )}
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-800 mb-1">Matière</label>
            <select
              value={filterMatiere}
              onChange={(e) => setFilterMatiere(e.target.value)}
              className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#C62828]/30"
            >
              <option value="">Toutes</option>
              {matieres.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-800 mb-1">Fourchette de dates</label>
            <div className="flex items-center gap-1.5">
              <select
                value={filterDateDu}
                onChange={(e) => { const v = e.target.value; setFilterDateDu(v); if (v && filterDateAu && filterDateAu < v) setFilterDateAu(v); }}
                className="flex-1 min-w-0 border rounded-lg px-2 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#C62828]/30"
                title="Premier jour inclus"
              >
                <option value="">Du début</option>
                {joursPlanning.map((d) => <option key={d} value={d}>{libJour(d)}</option>)}
              </select>
              <span className="text-xs text-gray-800">au</span>
              <select
                value={filterDateAu}
                onChange={(e) => { const v = e.target.value; setFilterDateAu(v); if (v && filterDateDu && filterDateDu > v) setFilterDateDu(v); }}
                className="flex-1 min-w-0 border rounded-lg px-2 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#C62828]/30"
                title="Dernier jour inclus"
              >
                <option value="">à la fin</option>
                {joursPlanning.map((d) => <option key={d} value={d} disabled={!!filterDateDu && d < filterDateDu}>{libJour(d)}</option>)}
              </select>
            </div>
            {filterDate && peutToutCocher && (
              <label
                className="mt-1.5 flex items-center gap-1.5 text-xs text-gray-800 cursor-pointer w-fit"
                title={selectedExId === ""
                  ? "Coche tous les créneaux affichés qui ont un examinateur (pour les retirer)"
                  : "Coche tous les créneaux affichés disponibles pour cet examinateur (un seul par horaire)"}
              >
                <input type="checkbox" checked={toutCoche} onChange={() => toggleAll(filtered.map((e) => e.id))} className="h-3.5 w-3.5 rounded accent-[#C62828] cursor-pointer" />
                Tout sélectionner ({filtered.length} créneau{filtered.length > 1 ? "x" : ""} affiché{filtered.length > 1 ? "s" : ""})
              </label>
            )}
          </div>
        </div>
        {/* Filtres secondaires repliés : l'essentiel (examinateur, matière, dates) reste visible */}
        {(() => {
          const nbSecondaires = [filterTriplet, filterSalle, filterSession, filterHeure, filterEtat, filterEx2, filterDoublon].filter(Boolean).length;
          return (
            <button
              type="button"
              onClick={() => setPlusDeFiltres((v) => !v)}
              aria-expanded={plusDeFiltres}
              className="flex items-center gap-1 text-xs font-medium text-gray-900 hover:underline w-fit"
            >
              <ChevronDown className={`h-3.5 w-3.5 transition-transform duration-150 ${plusDeFiltres ? "rotate-180" : ""}`} />
              {plusDeFiltres ? "Moins de filtres" : "Plus de filtres"}
              {nbSecondaires > 0 && (
                <span className="ml-1 rounded-full bg-[#C62828] px-1.5 text-[11px] font-semibold text-white">{nbSecondaires} actif{nbSecondaires > 1 ? "s" : ""}</span>
              )}
            </button>
          );
        })()}
        {plusDeFiltres && (
        <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-6 gap-3">
          <div>
            <label className="block text-xs font-medium text-gray-800 mb-1">Triplet</label>
            <select
              value={filterTriplet}
              onChange={(e) => setFilterTriplet(e.target.value)}
              title="Triplet de la matrice de la journée type ; à combiner avec la date"
              className="w-full border rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#C62828]/30"
            >
              <option value="">Tous les triplets</option>
              {Array.from(new Set(epreuves.flatMap((e) => (e.triplet ? [e.triplet] : []))))
                .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
                .map((tr) => <option key={tr} value={tr}>{tr}</option>)}
              {epreuves.some((e) => !e.triplet) && <option value="__sans">Sans triplet</option>}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-800 mb-1">Salle</label>
            <select
              value={filterSalle}
              onChange={(e) => setFilterSalle(e.target.value)}
              title="Salle d'examen du créneau"
              className="w-full border rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#C62828]/30"
            >
              <option value="">Toutes les salles</option>
              {Array.from(new Set(epreuves.flatMap((e) => (e.salle_intitule ? [e.salle_intitule] : []))))
                .sort((a, b) => a.localeCompare(b, "fr", { numeric: true }))
                .map((sa) => <option key={sa} value={sa}>{sa}</option>)}
              {epreuves.some((e) => !e.salle_intitule) && <option value="__sans">Sans salle</option>}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-800 mb-1">Session</label>
            <select
              value={filterSession}
              onChange={(e) => setFilterSession(e.target.value as "" | "MATIN" | "APRES_MIDI")}
              className="w-full border rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#C62828]/30"
            >
              <option value="">Matin et après-midi</option>
              <option value="MATIN">Matin</option>
              <option value="APRES_MIDI">Après-midi</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-800 mb-1">Horaire</label>
            <select
              value={filterHeure}
              onChange={(e) => setFilterHeure(e.target.value)}
              className="w-full border rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#C62828]/30"
            >
              <option value="">Tous les horaires</option>
              {Array.from(new Set(epreuves.map((e) => e.heure_debut))).sort().map((h) => <option key={h} value={h}>{h}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-800 mb-1">Affectation</label>
            <select
              value={filterEtat}
              onChange={(e) => setFilterEtat(e.target.value as "" | "sans" | "avec" | "lui")}
              className="w-full border rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#C62828]/30"
            >
              <option value="">Toutes les épreuves</option>
              <option value="sans">Sans examinateur</option>
              <option value="avec">Avec examinateur</option>
              <option value="lui" disabled={selectedExId === ""}>Affectées à l&apos;examinateur choisi</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-800 mb-1">2ᵉ examinateur</label>
            <select
              value={filterEx2}
              onChange={(e) => setFilterEx2(e.target.value)}
              className="w-full border rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#C62828]/30"
            >
              <option value="">Tous</option>
              <option value="__avec">Avec 2ᵉ examinateur</option>
              <option value="__sans">Sans 2ᵉ examinateur</option>
              {examinateurs.map((ex) => (
                <option key={ex.id} value={String(ex.id)}>{ex.nom} {ex.prenom}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-800 mb-1">Doublons</label>
            <select
              value={filterDoublon}
              onChange={(e) => setFilterDoublon(e.target.value)}
              title="Dédoublement de jury : plusieurs épreuves en parallèle sur le même créneau (même date, matière et horaire)"
              className="w-full border rounded-lg px-3 py-2 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-[#C62828]/30"
            >
              <option value="">Tous les créneaux</option>
              <option value="__doublons">Créneaux dédoublés</option>
              <option value="__simples">Créneaux simples</option>
              {maxJurys > 1 && Array.from({ length: maxJurys }, (_, i) => String(i + 1)).map((r) => (
                <option key={r} value={r}>Jury #{r} des doublons</option>
              ))}
            </select>
          </div>
        </div>
        )}
        {(filterMatiere || filterDate || filterSession || filterHeure || filterTriplet || filterSalle || filterEtat || filterEx2 || filterDoublon) && (
          <div className="flex items-center gap-3 text-xs text-gray-800">
            <span>{filtered.length} épreuve{filtered.length > 1 ? "s" : ""} affichée{filtered.length > 1 ? "s" : ""} sur {epreuves.length}</span>
            <button
              onClick={() => { setFilterMatiere(""); setFilterDate(""); setFilterSession(""); setFilterHeure(""); setFilterTriplet(""); setFilterSalle(""); setFilterEtat(""); setFilterEx2(""); setFilterDoublon(""); }}
              className="text-[#C62828] hover:underline"
            >
              Réinitialiser les filtres
            </button>
          </div>
        )}

        {filtered.length > 0 && (
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="text-xs text-gray-800">{assigned}/{filtered.length} attribué(s)</span>
              <div className="w-32 bg-gray-100 rounded-full h-1.5">
                <div className="bg-[#C62828] h-1.5 rounded-full" style={{ width: `${filtered.length ? (assigned / filtered.length) * 100 : 0}%` }} />
              </div>
            </div>
            {selected.size > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setSelected(new Set())}
                className="px-3 py-1.5 text-sm font-medium text-gray-800 rounded-lg hover:bg-black/5 transition"
              >
                Désélectionner
              </button>
              <button
                onClick={handleRetirer}
                disabled={retrait || aRetirer.length === 0}
                title={aRetirer.length === 0
                  ? (selectedEx ? `${selectedEx.prenom} ${selectedEx.nom} n'est affecté à aucun des créneaux cochés` : "Aucun examinateur sur les créneaux cochés")
                  : undefined}
                className="flex items-center gap-1.5 px-4 py-1.5 border border-red-300 bg-white text-red-800 text-sm font-semibold rounded-lg hover:bg-red-50 transition disabled:opacity-50"
              >
                {retrait ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                {selectedEx ? `Retirer ${selectedEx.nom}` : "Retirer les examinateurs"} ({aRetirer.length})
              </button>
            {selectedExId && (
              <button
                onClick={handleAssign}
                disabled={assigning}
                className="flex items-center gap-1.5 px-4 py-1.5 bg-[#C62828] text-white text-sm font-semibold rounded-lg hover:bg-[#B71C1C] transition disabled:opacity-50"
              >
                {assigning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                Affecter {selected.size} créneau{selected.size > 1 ? "x" : ""}
              </button>
            )}
            </div>
            )}
          </div>
        )}
      </div>

      {/* Incohérences : examinateur sur deux épreuves en même temps */}
      {incoherencesEx.length > 0 && (
        <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-red-700 shrink-0" />
            <p className="text-sm font-semibold text-red-900">
              {incoherencesEx.length} examinateur{incoherencesEx.length > 1 ? "s" : ""} sur plusieurs épreuves en même temps
            </p>
            {incoherencesEx.length > 5 && (
              <button onClick={() => setToutesIncoherencesEx((v) => !v)} className="ml-auto text-xs font-medium text-red-900 underline">
                {toutesIncoherencesEx ? "Réduire" : `Tout afficher (${incoherencesEx.length})`}
              </button>
            )}
          </div>
          <ul className="mt-2 space-y-1">
            {(toutesIncoherencesEx ? incoherencesEx : incoherencesEx.slice(0, 5)).map((i) => (
              <li key={i.cle} className="flex items-start gap-2 text-xs text-red-950">
                <span className="font-semibold whitespace-nowrap">
                  {new Date(i.date + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" })}
                </span>
                <span className="flex-1">{i.texte}</span>
                <button
                  onClick={() => voirIncoherenceEx(i.date)}
                  className="shrink-0 px-2 py-0.5 rounded border border-red-300 bg-white text-red-900 font-medium hover:bg-red-100 transition"
                  title="Afficher cette journée (épreuves en cause en rouge)"
                >
                  Voir
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Conflicts */}
      {conflicts.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
          <div className="flex items-start gap-3 mb-2">
            <p className="text-sm font-semibold text-amber-800">
              &#9888; {conflicts.length} créneau{conflicts.length > 1 ? "x" : ""} non affecté{conflicts.length > 1 ? "s" : ""}
              {selectedEx ? ` à ${selectedEx.prenom} ${selectedEx.nom}` : ""}
            </p>
            <button
              onClick={() => setConflicts([])}
              className="ml-auto shrink-0 text-xs font-medium text-amber-900 underline underline-offset-2 hover:opacity-80"
            >
              Fermer
            </button>
          </div>
          <ul className="space-y-1">
            {conflicts.map((c, i) => (
              <li key={i} className="text-xs text-amber-700">
                {new Date(c.date + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" })} {c.heure} — {c.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Slots by date */}
      {loading ? (
        <ChargementListe />
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-black/15 p-14 text-center">
          <p className="text-gray-700 font-medium">{selectedExId ? "Aucun créneau pour les matières de cet examinateur" : "Aucun créneau"}</p>
        </div>
      ) : (
        dates.map((date) => {
          const eps = filtered.filter((e) => e.date === date);
          const allIds = eps.map((e) => e.id);
          const selectableIds = allIds.filter((id) => {
            const ep = eps.find((e) => e.id === id)!;
            return !isIndispo(ep) && !dejaOccupe(ep);
          });
          const allChecked = allIds.some((id) => selected.has(id));

          return (
            <div key={date}>
              <div className="flex items-center gap-2 mb-2">
                {(selectedExId ? selectableIds.length > 0 : eps.some(aUnExaminateur)) && (
                  <input
                    type="checkbox"
                    checked={allChecked}
                    onChange={() => toggleAll(allIds)}
                    className="h-3.5 w-3.5 rounded accent-[#C62828]"
                  />
                )}
                <p className="text-xs font-semibold text-gray-700 uppercase tracking-wide">
                  {new Date(date + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })}
                </p>
              </div>
              <div className="bg-white rounded-xl shadow-sm overflow-clip border border-black/5">
                <table className="w-full text-sm">
                  <thead className="[&_th]:sticky [&_th]:z-10 [&_th]:bg-[#F5F5F5] [&_th]:shadow-[inset_0_-1px_0_rgba(0,0,0,0.08)] [&_th]:top-0">
                    <tr className="border-b bg-black/[0.02]">
                      <th className="w-8 px-3 py-2" />
                      <th
                        className="text-left px-4 py-2 font-medium text-gray-700 text-xs"
                        title="Triplet de la matrice de la journée type (Journée-types > Matrice oraux)"
                      >
                        Triplet
                      </th>
                      <th className="text-left px-4 py-2 font-medium text-gray-700 text-xs">Horaire</th>
                      <th className="text-left px-4 py-2 font-medium text-gray-700 text-xs">Matière</th>
                      <th className="text-left px-4 py-2 font-medium text-gray-700 text-xs">Salle</th>
                      <th className="text-left px-4 py-2 font-medium text-gray-700 text-xs">Candidat</th>
                      <th className="text-left px-4 py-2 font-medium text-gray-700 text-xs">Exam. 1</th>
                      <th className="text-left px-4 py-2 font-medium text-gray-700 text-xs">Exam. 2</th>
                      <th className="text-left px-4 py-2 font-medium text-gray-700 text-xs">Statut</th>
                    </tr>
                  </thead>
                  <tbody>
                    {eps.map((ep, i) => {
                      const bloque = blocage(ep);
                      const indispo = !!bloque;
                      const isChecked = selected.has(ep.id);
                      const isMine1 = selectedExId !== "" && ep.examinateur_id === (selectedExId as number);
                      const isMine2 = selectedExId !== "" && ep.examinateur2_id === (selectedExId as number);
                      const isDead = deassigning !== null;

                      return (
                        <tr
                          key={ep.id}
                          onClick={() => (selectedExId || aUnExaminateur(ep)) && toggle(ep.id, indispo)}
                          className={`border-b last:border-0 transition cursor-default ${
                            motifsEx.has(ep.id) ? "bg-red-50" : isChecked ? "bg-red-50/60" : i % 2 === 0 ? "" : "bg-black/[0.01]"
                          } ${(selectedExId || aUnExaminateur(ep)) && !indispo ? "hover:bg-black/[0.02] cursor-pointer" : ""}`}
                        >
                            {/* Case à cocher : pour affecter (examinateur choisi) ou retirer (sans
                                examinateur choisi : seulement les créneaux qui en ont un) */}
                            <td className="px-3 py-3 text-center" onClick={(e) => e.stopPropagation()}>
                              {!selectedExId && !aUnExaminateur(ep) ? null : indispo ? (
                                <span title={bloque?.detail} className="text-amber-600 text-xs">&#9888;</span>
                              ) : (
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => toggle(ep.id, false)}
                                  className="h-3.5 w-3.5 rounded accent-[#C62828]"
                                />
                              )}
                            </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            {ep.triplet ? (
                              <span className="text-xs font-bold px-2 py-0.5 rounded bg-gray-100 text-gray-900 tabular-nums">{ep.triplet}</span>
                            ) : (
                              <span className="text-xs text-gray-700" title="Journée générée sans matrice de journée type">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-gray-800 whitespace-nowrap">
                            {motifsEx.has(ep.id) && (
                              <span title={motifsEx.get(ep.id)} className="mr-1.5 cursor-help text-red-700 font-sans font-bold">⚠</span>
                            )}
                            {ep.heure_debut.slice(0,5)} – {ep.heure_fin.slice(0,5)}
                            {bloque && (
                              <span title={bloque.detail} className="ml-1.5 text-[11px] bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-medium">{bloque.court}</span>
                            )}
                          </td>
                          <td className="px-4 py-3 font-medium text-xs text-gray-700 whitespace-nowrap">
                            {ep.matiere}
                            {estDoublon(ep) && (
                              <span
                                className="ml-1.5 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-semibold align-middle"
                                style={{ backgroundColor: "#EEF2FF", color: "#3730A3" }}
                                title={`Créneau dédoublé : jury ${rangJury.get(ep.id)} sur ${tailleCreneau.get(cleCreneau(ep))}${ep.salle_intitule ? `, salle ${ep.salle_intitule}` : ", salle non affectée"}`}
                              >
                                Jury #{rangJury.get(ep.id)}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs whitespace-nowrap">
                            {ep.salle_intitule
                              ? <span className="font-semibold text-gray-900">{ep.salle_intitule}</span>
                              : <span className="text-gray-700" title="Salle à affecter dans Salles & surveillants">—</span>}
                          </td>
                          <td className="px-4 py-3 text-xs text-gray-800" onClick={(e) => e.stopPropagation()}>
                            {ep.candidat_id ? (
                              <button
                                type="button"
                                onClick={() => ouvrirFicheCandidat(planningId, ep.candidat_id!)}
                                title="Ouvrir la fiche du candidat (Candidats > Liste)"
                                className={lienNom}
                              >
                                {`${ep.candidat_prenom ?? ""} ${ep.candidat_nom ?? ""}`.trim()}
                              </button>
                            ) : <span className="text-gray-700 italic">—</span>}
                          </td>
                          <td className="px-4 py-3 text-xs" onClick={(e) => e.stopPropagation()}>
                            {ep.examinateur_id ? (
                              <span className={`flex items-center gap-1 ${isMine1 ? "text-[#C62828] font-semibold" : "text-gray-800"}`}>
                                <button
                                  type="button"
                                  onClick={() => onOuvrirExaminateur?.(ep.examinateur_id!)}
                                  title="Ouvrir la fiche de l'examinateur"
                                  className={lienNom}
                                >
                                  {ep.examinateur_nom} {ep.examinateur_prenom?.charAt(0)}.
                                </button>
                                {isMine1 && (
                                  <button
                                    onClick={() => handleDeassign(ep.id, 1)}
                                    disabled={isDead}
                                    className="text-gray-700 hover:text-red-500 transition ml-0.5"
                                    title="Désaffecter" aria-label="Désaffecter"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                )}
                              </span>
                            ) : <span className="text-gray-700">—</span>}
                          </td>
                          <td className="px-4 py-3 text-xs" onClick={(e) => e.stopPropagation()}>
                            {ep.examinateur2_id ? (
                              <span className={`flex items-center gap-1 ${isMine2 ? "text-[#C62828] font-semibold" : "text-gray-800"}`}>
                                <button
                                  type="button"
                                  onClick={() => onOuvrirExaminateur?.(ep.examinateur2_id!)}
                                  title="Ouvrir la fiche de l'examinateur"
                                  className={lienNom}
                                >
                                  {ep.examinateur2_nom} {ep.examinateur2_prenom?.charAt(0)}.
                                </button>
                                {isMine2 && (
                                  <button
                                    onClick={() => handleDeassign(ep.id, 2)}
                                    disabled={isDead}
                                    className="text-gray-700 hover:text-red-500 transition ml-0.5"
                                    title="Désaffecter" aria-label="Désaffecter"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                )}
                              </span>
                            ) : <span className="text-gray-700">—</span>}
                          </td>
                          <td className="px-4 py-3">
                            <StatutBadge statut={ep.statut} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

function MatieresCheckboxes({
  selected,
  onChange,
  matieres,
}: {
  selected: string[];
  onChange: (v: string[]) => void;
  matieres: MatiereItem[];
}) {
  const toggle = (intitule: string) => {
    onChange(selected.includes(intitule) ? selected.filter((m) => m !== intitule) : [...selected, intitule]);
  };
  if (matieres.length === 0)
    return <p className="text-xs text-gray-700 italic">Aucune matière configurée dans Paramétrages.</p>;
  return (
    <div className="flex flex-wrap gap-2">
      {matieres.filter((m) => m.active).map((m) => (
        <button
          key={m.id}
          type="button"
          onClick={() => toggle(m.intitule)}
          className={`px-2.5 py-1 rounded-lg border text-sm transition ${
            selected.includes(m.intitule)
              ? "bg-blue-600 text-white border-blue-600"
              : "bg-white text-gray-800 border-black/15 hover:border-black/30"
          }`}
        >
          {m.intitule}
        </button>
      ))}
    </div>
  );
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatDt(iso: string): string {
  try {
    return new Date(iso).toLocaleString("fr-FR", {
      day: "2-digit", month: "2-digit", year: "numeric",
      hour: "2-digit", minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

// ── Indisponibilités ──────────────────────────────────────────────────────────

function IndisponibilitesSection({ examinateurId, onLoad }: { examinateurId: number; onLoad?: (items: Indisponibilite[]) => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Indisponibilite[]>([]);
  const [loading, setLoading] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [debut, setDebut] = useState("");
  const [fin, setFin] = useState("");
  const [comment, setComment] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    const data = await get<Indisponibilite[]>(`examinateurs/${examinateurId}/indisponibilites`).catch(() => []);
    setItems(data);
    onLoad?.(data);
    setLoading(false);
  }, [examinateurId]);

  useEffect(() => { load(); }, [load]);

  async function save() {
    setSaving(true); setErr("");
    try {
      if (editingId) {
        await put(`examinateurs/${examinateurId}/indisponibilites/${editingId}`, { debut, fin, commentaire: comment || null });
      } else {
        await post(`examinateurs/${examinateurId}/indisponibilites`, { debut, fin, commentaire: comment || null });
      }
      setShowAdd(false); setEditingId(null); setDebut(""); setFin(""); setComment("");
      load();
    } catch (e: unknown) { setErr(e instanceof Error ? e.message : "Erreur"); }
    finally { setSaving(false); }
  }

  function startEdit(item: Indisponibilite) {
    setEditingId(item.id);
    setDebut(item.debut.slice(0, 16));
    setFin(item.fin.slice(0, 16));
    setComment(item.commentaire ?? "");
    setShowAdd(true);
  }

  async function remove(id: number) {
    if (!await confirm("Supprimer cette indisponibilité ?", { confirmLabel: "Supprimer", danger: true })) return;
    await del(`examinateurs/${examinateurId}/indisponibilites/${id}`);
    toast.success("Indisponibilité supprimée");
    load();
  }

  return (
    <div className="border rounded-xl overflow-hidden">
      <button
        onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between px-4 py-3 bg-black/[0.02] hover:bg-black/[0.04] transition text-sm font-medium"
      >
        <span className="flex items-center gap-2">
          <span>Indisponibilités</span>
          {items.length > 0 && (
            <span className="text-[11px] bg-amber-100 text-amber-700 rounded-full px-1.5 py-0.5 font-semibold">{items.length}</span>
          )}
        </span>
        <span className="text-gray-700 text-xs">{open ? "▲" : "▼"}</span>
      </button>

      {open && (
        <div className="p-4 space-y-3">
          {loading ? <div className="text-center py-4"><Spinner /></div> : items.length === 0 ? (
            <p className="text-sm text-gray-700 text-center py-2">Aucune indisponibilité enregistrée.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-xs text-gray-700">
                  <th className="text-left py-1.5 font-medium">Début</th>
                  <th className="text-left py-1.5 font-medium">Fin</th>
                  <th className="text-left py-1.5 font-medium">Commentaire</th>
                  <th className="py-1.5" />
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className="border-b last:border-0">
                    <td className="py-2 pr-3 whitespace-nowrap text-sm">{formatDt(item.debut)}</td>
                    <td className="py-2 pr-3 whitespace-nowrap text-sm">{formatDt(item.fin)}</td>
                    <td className="py-2 text-gray-800 text-sm">{item.commentaire ?? "—"}</td>
                    <td className="py-2 text-right whitespace-nowrap">
                      <button onClick={() => startEdit(item)} className="text-xs text-blue-500 hover:text-blue-700 mr-3">Éditer</button>
                      <button onClick={() => remove(item.id)} className="text-xs text-red-400 hover:text-red-600">Supprimer</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {showAdd ? (
            <div className="bg-black/[0.02] rounded-lg p-3 space-y-2 border">
              <div className="grid grid-cols-2 gap-2">
                <Field label="Début"><Input type="datetime-local" value={debut} onChange={(e) => setDebut(e.target.value)} /></Field>
                <Field label="Fin"><Input type="datetime-local" value={fin} onChange={(e) => setFin(e.target.value)} /></Field>
              </div>
              <Field label="Commentaire">
                <Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="ex : Voyage professionnel" />
              </Field>
              <ErrorMsg msg={err} />
              <div className="flex gap-2">
                <Btn label={saving ? "Enregistrement…" : editingId ? "Modifier" : "Ajouter"} onClick={save} disabled={saving || !debut || !fin} small />
                <Btn label="Annuler" onClick={() => { setShowAdd(false); setEditingId(null); setErr(""); }} variant="ghost" small />
              </div>
            </div>
          ) : (
            <button
              onClick={() => { setShowAdd(true); setEditingId(null); setDebut(""); setFin(""); setComment(""); }}
              className="flex items-center gap-1 text-sm text-[#C62828] hover:underline"
            >
              <Plus className="h-3.5 w-3.5" /> Ajouter une indisponibilité
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ── Créneaux de l'examinateur ─────────────────────────────────────────────────

// Filtres de la liste des créneaux — tenus par la fiche, car l'export du planning les reprend
type FiltresCreneaux = {
  matiere: string;
  examinateur: string;
  candidat: string;
  jour: string;
  heure: string;
  occupe: "" | "avec" | "sans"; // "" = tous les créneaux
};
const FILTRES_CRENEAUX_VIDES: FiltresCreneaux = { matiere: "", examinateur: "", candidat: "", jour: "", heure: "", occupe: "" };

function CreneauxExaminateur({
  planningId,
  examinateur,
  indisponibilites,
  filtres,
  onFiltres,
}: {
  planningId: number;
  examinateur: Examinateur;
  indisponibilites: Indisponibilite[];
  filtres: FiltresCreneaux;
  onFiltres: (f: FiltresCreneaux) => void;
}) {
  const [epreuves, setEpreuves] = useState<EpreuveFlat[]>([]);
  const [loading, setLoading] = useState(true);
  const { examinateur: fExaminateur, candidat: fCandidat, heure: fHeure, jour: fJour, matiere: fMatiere, occupe: fOccupe } = filtres;
  const maj = (champ: Partial<FiltresCreneaux>) => onFiltres({ ...filtres, ...champ });
  const setFExaminateur = (v: string) => maj({ examinateur: v });
  const setFCandidat = (v: string) => maj({ candidat: v });
  const setFHeure = (v: string) => maj({ heure: v });
  const setFMatiere = (v: string) => maj({ matiere: v });
  const setFOccupe = (v: "" | "avec" | "sans") => maj({ occupe: v });
  // Changer de jour : l'heure choisie n'est gardée que si elle existe ce jour-là
  const setFJour = (v: string) => maj({
    jour: v,
    heure: fHeure && epreuves.some((e) => (!v || e.date === v) && e.heure_debut === fHeure) ? fHeure : "",
  });

  useEffect(() => {
    setLoading(true);
    get<EpreuveFlat[]>(`plannings/${planningId}/epreuves`)
      .then((all) => setEpreuves(all.filter((e) => examinateur.matieres.includes(e.matiere))))
      .catch(() => setEpreuves([]))
      .finally(() => setLoading(false));
  }, [planningId, examinateur.id, examinateur.matieres.join(",")]);

  function isIndispo(date: string, heure_debut: string): boolean {
    const slotDt = new Date(`${date}T${heure_debut}:00`);
    return indisponibilites.some((i) => slotDt >= new Date(i.debut) && slotDt < new Date(i.fin));
  }

  if (loading) return <div className="flex justify-center py-6"><Spinner /></div>;
  if (epreuves.length === 0)
    return <p className="text-sm text-gray-700 text-center py-4">Aucun créneau dans ce planning pour ces matières.</p>;

  const contient = (texte: string, q: string) => contientMots(texte, q);
  const jours = [...new Set(epreuves.map((e) => e.date))].sort();
  const matieresCreneaux = [...new Set(epreuves.map((e) => e.matiere))].sort();
  const matiere = matieresCreneaux.includes(fMatiere) ? fMatiere : "";
  const heures = [...new Set(epreuves.filter((e) => !fJour || e.date === fJour).map((e) => e.heure_debut))].sort();
  const heure = heures.includes(fHeure) ? fHeure : "";
  const filtrees = epreuves.filter((e) => {
    if (matiere && e.matiere !== matiere) return false;
    if (fJour && e.date !== fJour) return false;
    if (heure && e.heure_debut !== heure) return false;
    if (fOccupe === "avec" && !e.candidat_id) return false;
    if (fOccupe === "sans" && e.candidat_id) return false;
    if (fExaminateur.trim()) {
      const noms = [e.examinateur_nom, e.examinateur_prenom, e.examinateur2_nom, e.examinateur2_prenom].filter(Boolean).join(" ");
      if (!contient(noms, fExaminateur)) return false;
    }
    if (fCandidat.trim() && !contient(`${e.candidat_nom ?? ""} ${e.candidat_prenom ?? ""}`, fCandidat)) return false;
    return true;
  });
  const filtresActifs = !!(fExaminateur.trim() || fCandidat.trim() || heure || fJour || matiere || fOccupe);
  // Affichage : par jour puis par heure ; colonne Matière seulement si l'examinateur en a plusieurs
  const parOrdre = [...filtrees].sort((a, b) => a.date.localeCompare(b.date) || a.heure_debut.localeCompare(b.heure_debut));
  const parJour = new Map<string, number>();
  for (const e of parOrdre) parJour.set(e.date, (parJour.get(e.date) ?? 0) + 1);
  const plusieursMatieres = matieresCreneaux.length > 1;
  const nbColonnes = plusieursMatieres ? 6 : 5;
  const champ = "text-xs text-gray-900 border border-black/15 rounded-lg px-2.5 py-1.5 bg-white focus:outline-none focus:ring-2 focus:ring-black/10";

  return (
    <div className="space-y-2">
      {/* Filtres de recherche */}
      <div className="rounded-xl border border-black/10 bg-black/[0.02] p-2.5 space-y-2">
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-2">
          <select value={matiere} onChange={(e) => setFMatiere(e.target.value)} aria-label="Filtrer par matière" className={champ}>
            <option value="">Toutes les matières</option>
            {matieresCreneaux.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
          <input type="text" value={fExaminateur} onChange={(e) => setFExaminateur(e.target.value)}
            placeholder="Examinateur…" aria-label="Filtrer par examinateur" className={champ} />
          <input type="text" value={fCandidat} onChange={(e) => setFCandidat(e.target.value)}
            placeholder="Candidat…" aria-label="Filtrer par candidat" className={champ} />
          <select value={fJour} onChange={(e) => setFJour(e.target.value)} aria-label="Filtrer par jour" className={champ}>
            <option value="">Tous les jours</option>
            {jours.map((d) => <option key={d} value={d}>{formatDate(d)}</option>)}
          </select>
          <select value={heure} onChange={(e) => setFHeure(e.target.value)} aria-label="Filtrer par heure de passage" className={champ}>
            <option value="">Toutes les heures</option>
            {heures.map((h) => <option key={h} value={h}>{h}</option>)}
          </select>
          <select value={fOccupe} onChange={(e) => setFOccupe(e.target.value as "" | "avec" | "sans")} aria-label="Filtrer par candidat assigné" className={champ}>
            <option value="">Avec et sans candidat</option>
            <option value="avec">Avec candidat</option>
            <option value="sans">Sans candidat</option>
          </select>
        </div>
        <div className="flex items-center justify-end gap-2 text-xs text-gray-900">
          <span><span className="font-semibold">{filtrees.length}</span> créneau{filtrees.length > 1 ? "x" : ""}{filtresActifs && <> sur {epreuves.length}</>}</span>
          {filtresActifs && (
            <button type="button" onClick={() => onFiltres(FILTRES_CRENEAUX_VIDES)}
              className="font-medium text-[#C62828] hover:underline">
              Réinitialiser
            </button>
          )}
        </div>
      </div>

    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-black/[0.03] border-b text-xs text-gray-800">
            <th className="px-3 py-2 w-6" />
            {plusieursMatieres && <th className="px-3 py-2 text-left font-medium">Matière</th>}
            <th className="px-3 py-2 text-left font-medium">Oral</th>
            <th className="px-3 py-2 text-left font-medium">Examinateur</th>
            <th className="px-3 py-2 text-left font-medium">Candidat</th>
            <th className="px-3 py-2 text-left font-medium">Alerte</th>
          </tr>
        </thead>
        <tbody>
          {filtrees.length === 0 && (
            <tr><td colSpan={nbColonnes} className="px-3 py-6 text-center text-sm text-gray-700">Aucun créneau ne correspond aux filtres.</td></tr>
          )}
          {parOrdre.map((e, i) => {
            const indispo = isIndispo(e.date, e.heure_debut);
            const nouveauJour = i === 0 || parOrdre[i - 1].date !== e.date;
            return (
              <Fragment key={e.id}>
              {/* Un intertitre par jour au lieu de la date répétée sur chaque ligne */}
              {nouveauJour && (
                <tr className="bg-gray-50 border-b">
                  <td colSpan={nbColonnes} className="px-3 py-1.5 text-xs font-semibold text-gray-900">
                    {formatDate(e.date)}
                    <span className="font-normal text-gray-800"> · {parJour.get(e.date)} créneau{(parJour.get(e.date) ?? 0) > 1 ? "x" : ""}</span>
                  </td>
                </tr>
              )}
              <tr className={`border-b last:border-0 ${indispo ? "bg-red-50/60" : "hover:bg-black/[0.01]"}`}>
                <td className="px-3 py-2 text-center">
                  <span className={`inline-block h-2 w-2 rounded-full ${indispo ? "bg-red-400" : "bg-green-400"}`} />
                </td>
                {plusieursMatieres && <td className="px-3 py-2 font-medium">{e.matiere}</td>}
                {/* Horaire de l'oral lui-même ; la préparation (qui commence avant) en dessous */}
                <td className="px-3 py-2 whitespace-nowrap" title={detailPrepa(e)}>
                  <span className="font-mono text-gray-900">{e.heure_debut.slice(0, 5)}–{e.heure_fin.slice(0, 5)}</span>
                  {!!e.preparation_minutes && (
                    <span className="block text-[11px] text-gray-800">prépa dès {debutPrepa(e)}</span>
                  )}
                </td>
                <td className="px-3 py-2 text-gray-800">
                  {e.examinateur_nom
                    ? `${e.examinateur_nom} ${e.examinateur_prenom ?? ""}`
                    : <span className="text-gray-700 italic">—</span>}
                </td>
                <td className="px-3 py-2">
                  {e.candidat_nom
                    ? <span>{e.candidat_nom} {e.candidat_prenom}</span>
                    : <span className="text-gray-700 italic">—</span>}
                </td>
                <td className="px-3 py-2">
                  {indispo && (
                    <span className="text-xs font-semibold text-red-600 bg-red-50 px-1.5 py-0.5 rounded">Indisponible !</span>
                  )}
                </td>
              </tr>
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
    </div>
  );
}

// ── Fiche détail examinateur ──────────────────────────────────────────────────

function ExaminateurFiche({
  ex,
  planningId,
  onUpdated,
  onDeleted,
}: {
  ex: Examinateur;
  planningId: number;
  onUpdated: (updated: Examinateur) => void;
  onDeleted: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const matieres = useMatieres();
  const [nom, setNom] = useState(ex.nom);
  const [prenom, setPrenom] = useState(ex.prenom);
  const [email, setEmail] = useState(ex.email);
  const [telephone, setTelephone] = useState(ex.telephone ?? "");
  const [etablissement, setEtablissement] = useState(ex.etablissement ?? "");
  const [codeUai, setCodeUai] = useState(ex.code_uai ?? "");
  const [commentaire, setCommentaire] = useState(ex.commentaire ?? "");
  const [selectedMatieres, setSelectedMatieres] = useState<string[]>(ex.matieres);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [identifiants, setIdentifiants] = useState<IdentifiantsGeneres | null>(null);
  // Export du planning de l'examinateur (mêmes documents que dans son espace)
  const [showExport, setShowExport] = useState(false);
  const [exportPerimetre, setExportPerimetre] = useState<"planning" | "tous">("planning");
  // Filtres de la liste des créneaux : l'export les reprend tels qu'affichés
  const [filtresCreneaux, setFiltresCreneaux] = useState<FiltresCreneaux>(FILTRES_CRENEAUX_VIDES);
  const [exportEnCours, setExportEnCours] = useState<"pdf" | "xlsx" | null>(null);
  const exporterPlanning = async (format: "pdf" | "xlsx") => {
    setExportEnCours(format);
    try {
      const f = filtresCreneaux;
      const params = new URLSearchParams({ format, inclure_sans_candidat: String(f.occupe !== "avec") });
      if (exportPerimetre === "planning") params.set("planning_id", String(planningId));
      if (f.jour) params.set("date", f.jour);
      if (f.matiere) params.set("matiere", f.matiere);
      if (f.heure) params.set("heure", f.heure);
      if (f.occupe) params.set("candidat", f.occupe);
      if (f.candidat.trim()) params.set("recherche_candidat", f.candidat.trim());
      if (f.examinateur.trim()) params.set("recherche_examinateur", f.examinateur.trim());
      const res = await fetch(`/api/backend/examinateurs/${ex.id}/planning-export?${params}`);
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.detail ?? "Erreur lors de l'export");
      }
      const blob = await res.blob();
      const cd = res.headers.get("content-disposition") ?? "";
      const nom = cd.match(/filename="([^"]+)"/)?.[1] ?? `planning_${ex.nom}.${format}`;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = nom;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
    finally { setExportEnCours(null); }
  };
  const [generationMdp, setGenerationMdp] = useState(false);
  // Même logique que les surveillants : nouveau mot de passe provisoire envoyé par email
  const envoyerIdentifiants = async () => {
    if (!await confirm(
      `Générer un nouveau mot de passe provisoire pour ${ex.prenom} ${ex.nom} et le lui envoyer par email ? Son mot de passe actuel ne fonctionnera plus.`,
      { confirmLabel: "Générer et envoyer", danger: true }
    )) return;
    setGenerationMdp(true);
    try {
      const r = await post<IdentifiantsGeneres>(`examinateurs/${ex.id}/envoyer-identifiants`, {});
      setIdentifiants(r);
      if (r.email_sent) toast.success("Identifiants envoyés par email");
      else toast.info("Nouveau mot de passe généré (email non envoyé)");
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
    finally { setGenerationMdp(false); }
  };
  const [indisponibilites, setIndisponibilites] = useState<Indisponibilite[]>([]);
  const [etablissements, setEtablissements] = useState<EtablissementItem[]>([]);
  const [searchEtab, setSearchEtab] = useState(ex.etablissement ? `${ex.etablissement}${ex.code_uai ? ` (${ex.code_uai})` : ""}` : "");
  const [showEtabList, setShowEtabList] = useState(false);

  useEffect(() => {
    get<EtablissementItem[]>("parametrages/etablissements/").then(setEtablissements).catch(erreurChargement);
  }, []);

  useEffect(() => {
    setNom(ex.nom); setPrenom(ex.prenom); setEmail(ex.email);
    setTelephone(ex.telephone ?? ""); setEtablissement(ex.etablissement ?? "");
    setCodeUai(ex.code_uai ?? ""); setCommentaire(ex.commentaire ?? "");
    setSelectedMatieres(ex.matieres); setErr("");
    setSearchEtab(ex.etablissement ? `${ex.etablissement}${ex.code_uai ? ` (${ex.code_uai})` : ""}` : "");
  }, [ex.id]);

  async function save() {
    setSaving(true); setErr("");
    try {
      const updated = await put<Examinateur>(`examinateurs/${ex.id}`, {
        nom: nom.trim().toUpperCase(), prenom: prenom.trim(), email: email.trim(),
        matieres: selectedMatieres,
        code_uai: codeUai.trim() || null,
        etablissement: etablissement.trim() || null,
        telephone: telephone.trim() || null,
        commentaire: commentaire.trim() || null,
      });
      toast.success("Examinateur modifié");
      // La réponse du PUT ne contient pas le statut pour le planning affiché (actif_planning,
      // calculé seulement par la liste) : sans ce report, la fiche passait à « Non associé »
      onUpdated({ ...updated, actif_planning: ex.actif_planning });
    } catch (e: unknown) { setErr(e instanceof Error ? e.message : "Erreur"); }
    finally { setSaving(false); }
  }

  async function toggleActif() {
    try {
      const newActif = ex.actif_planning !== true;
      const updated = await patch<Examinateur>(
        `examinateurs/${ex.id}/plannings/${planningId}`,
        { actif: newActif }
      );
      toast.success(newActif ? "Actif pour ce planning" : "Inactif pour ce planning");
      onUpdated(updated);
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : "Erreur"); }
  }

  async function deleteEx() {
    if (!await confirm(`Supprimer ${ex.prenom} ${ex.nom} ?`, { confirmLabel: "Supprimer", danger: true })) return;
    try { await del(`examinateurs/${ex.id}`); toast.success("Examinateur supprimé"); onDeleted(); }
    catch (e: unknown) { toast.error(e instanceof Error ? e.message : "Erreur"); }
  }

  return (
    <div className="overflow-y-auto h-full">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-4 border-b sticky top-0 bg-white z-10">
        <div>
          <p className="text-xs text-gray-700 uppercase tracking-wide mb-0.5">Examinateur</p>
          <h3 className="text-lg font-semibold">{ex.prenom} {ex.nom}</h3>
          <div className="flex flex-wrap gap-1 mt-1">
            {ex.matieres.map((m) => (
              <span key={m} className="text-[11px] bg-blue-50 text-blue-700 rounded px-1.5 py-0.5 font-medium">{m}</span>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0 mt-1">
          <button
            onClick={toggleActif}
            className={`flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border font-medium transition ${
              ex.actif_planning === true
                ? "bg-green-50 text-green-700 border-green-200 hover:bg-green-100"
                : ex.actif_planning === false
                  ? "bg-orange-50 text-orange-700 border-orange-200 hover:bg-orange-100"
                  : "bg-black/5 text-gray-700 border-black/10 hover:bg-black/10"
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${ex.actif_planning === true ? "bg-green-500" : ex.actif_planning === false ? "bg-orange-400" : "bg-black/30"}`} />
            {ex.actif_planning === true ? "Actif ce planning" : ex.actif_planning === false ? "Inactif ce planning" : "Non associé"}
          </button>
          <button
            onClick={envoyerIdentifiants}
            disabled={generationMdp}
            title="Générer un mot de passe provisoire et l'envoyer par email"
            className="text-xs px-2.5 py-1.5 rounded-lg border border-black/15 text-gray-900 hover:bg-black/5 transition-colors font-medium flex items-center gap-1 disabled:opacity-50"
          >
            {generationMdp ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />} Identifiants
          </button>
          <button
            onClick={() => setShowExport(true)}
            className="text-xs px-2.5 py-1.5 rounded-lg border border-black/15 text-gray-900 hover:bg-black/5 transition-colors font-medium flex items-center gap-1"
          >
            <Download className="h-3 w-3" /> Exporter le planning
          </button>
          <MenuLigne nom={`${ex.prenom} ${ex.nom}`} onSupprimer={deleteEx} />
        </div>
      </div>

      <div className="px-6 py-5 space-y-5">
        {/* Infos */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Nom"><Input value={nom} onChange={(e) => setNom(e.target.value)} /></Field>
          <Field label="Prénom"><Input value={prenom} onChange={(e) => setPrenom(e.target.value)} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label="Téléphone"><Input value={telephone} onChange={(e) => setTelephone(e.target.value)} placeholder="06 12 34 56 78" /></Field>
        </div>
        <Field label="Établissement">
          <div className="relative">
            <Input
              value={searchEtab}
              onChange={(e) => {
                setSearchEtab(e.target.value);
                setShowEtabList(true);
                if (!e.target.value) { setEtablissement(""); setCodeUai(""); }
              }}
              onFocus={() => setShowEtabList(true)}
              onBlur={() => setTimeout(() => setShowEtabList(false), 150)}
              placeholder={etablissements.length === 0 ? "Saisir manuellement…" : "Rechercher un établissement…"}
            />
            {showEtabList && etablissements.filter((e) => {
              const q = searchEtab.toLowerCase();
              return e.nom.toLowerCase().includes(q) || e.code_uai.toLowerCase().includes(q) || (e.ville ?? "").toLowerCase().includes(q);
            }).slice(0, 50).length > 0 && (
              <div className="absolute z-50 mt-1 w-full bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {etablissements.filter((e) => {
                  const q = searchEtab.toLowerCase();
                  return e.nom.toLowerCase().includes(q) || e.code_uai.toLowerCase().includes(q) || (e.ville ?? "").toLowerCase().includes(q);
                }).slice(0, 50).map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    onMouseDown={() => {
                      setEtablissement(e.nom);
                      setCodeUai(e.code_uai);
                      setSearchEtab(`${e.nom} (${e.code_uai})${e.ville ? ` — ${e.ville}` : ""}`);
                      setShowEtabList(false);
                    }}
                    className="w-full text-left px-3 py-2 text-sm hover:bg-blue-50 border-b last:border-0"
                  >
                    <span className="font-medium">{e.nom}</span>
                    <span className="text-gray-800 ml-2 text-xs">{e.code_uai}{e.ville ? ` — ${e.ville}` : ""}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </Field>
        <Field label="Code UAI"><Input value={codeUai} onChange={(e) => setCodeUai(e.target.value)} placeholder="ex. 0750001A" /></Field>
        <Field label="Matière(s)">
          <MatieresCheckboxes selected={selectedMatieres} onChange={setSelectedMatieres} matieres={matieres} />
        </Field>
        <Field label="Commentaire">
          <textarea aria-label="Remarques sur cet examinateur"
            value={commentaire}
            onChange={(e) => setCommentaire(e.target.value)}
            rows={2}
            placeholder="Remarques sur cet examinateur…"
            className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-black/10 resize-none"
          />
        </Field>
        <ErrorMsg msg={err} />
        <Btn label={saving ? "Enregistrement…" : "Enregistrer"} onClick={save} disabled={saving} />

        {/* Indisponibilités */}
        <IndisponibilitesSection examinateurId={ex.id} onLoad={setIndisponibilites} />

        {/* Créneaux */}
        <div>
          <p className="text-xs font-semibold text-gray-700 uppercase tracking-widest mb-3">Créneaux</p>
          <CreneauxExaminateur
            planningId={planningId}
            examinateur={ex}
            indisponibilites={indisponibilites}
            filtres={filtresCreneaux}
            onFiltres={setFiltresCreneaux}
          />
        </div>
      </div>

      {/* Modal identifiants */}
      <Modal open={showExport} onClose={() => setShowExport(false)} title={`Planning de ${ex.prenom} ${ex.nom}`}>
        <div className="space-y-4">
          <p className="text-sm text-gray-900">
            Mêmes documents que ceux que l&apos;examinateur télécharge depuis son espace : PDF prêt à imprimer,
            ou Excel (avec les notes).
          </p>
          <Field label="Périmètre">
            <Select value={exportPerimetre} onChange={(e) => setExportPerimetre(e.target.value as "planning" | "tous")}>
              <option value="planning">Ce planning uniquement</option>
              <option value="tous">Tous les plannings</option>
            </Select>
          </Field>
          <div className="rounded-lg border border-black/10 bg-black/[0.02] px-3 py-2.5 text-sm text-gray-900">
            <p className="font-medium mb-1">Filtres de la liste des créneaux appliqués :</p>
            {(() => {
              const f = filtresCreneaux;
              const actifs = [
                f.matiere && `matière ${f.matiere}`,
                f.examinateur.trim() && `examinateur « ${f.examinateur.trim()} »`,
                f.candidat.trim() && `candidat « ${f.candidat.trim()} »`,
                f.jour && `journée du ${formatDate(f.jour)}`,
                f.heure && `passage à ${f.heure}`,
                f.occupe === "avec" ? "créneaux avec candidat" : f.occupe === "sans" ? "créneaux sans candidat" : "",
              ].filter(Boolean);
              return actifs.length
                ? <p>{actifs.join(" · ")}</p>
                : <p>Aucun : tous les créneaux de l&apos;examinateur, avec et sans candidat.</p>;
            })()}
            <p className="text-xs text-gray-700 mt-1.5">Modifiez les filtres sous « Créneaux » pour changer le contenu de l&apos;export.</p>
          </div>
          <div className="flex gap-2 justify-end">
            {(["pdf", "xlsx"] as const).map((f) => (
              <Btn
                key={f}
                label={exportEnCours === f ? "Génération…" : f === "pdf" ? "Télécharger le PDF" : "Télécharger l'Excel"}
                icon={exportEnCours === f ? Loader2 : Download}
                small
                variant={f === "pdf" ? "primary" : "ghost"}
                disabled={exportEnCours !== null}
                onClick={() => exporterPlanning(f)}
              />
            ))}
          </div>
        </div>
      </Modal>

      {identifiants && <CredentialsModal {...identifiants} onClose={() => setIdentifiants(null)} />}
    </div>
  );
}

// ── Formulaire création ───────────────────────────────────────────────────────

function CreateExaminateurForm({
  planningId,
  onCreated,
  onCancel,
}: {
  planningId: number;
  onCreated: (res: IdentifiantsGeneres) => void;
  onCancel: () => void;
}) {
  const matieres = useMatieres();
  const [nom, setNom] = useState("");
  const [prenom, setPrenom] = useState("");
  const [email, setEmail] = useState("");
  const [telephone, setTelephone] = useState("");
  const [selectedMatieres, setSelectedMatieres] = useState<string[]>([]);
  const [codeUai, setCodeUai] = useState("");
  const [etablissement, setEtablissement] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [etablissements, setEtablissements] = useState<EtablissementItem[]>([]);
  const [searchEtab, setSearchEtab] = useState("");
  const [showEtabList, setShowEtabList] = useState(false);

  useEffect(() => {
    get<EtablissementItem[]>("parametrages/etablissements/").then(setEtablissements).catch(erreurChargement);
  }, []);

  const filteredEtabs = etablissements.filter((e) => {
    const q = searchEtab.toLowerCase();
    return e.nom.toLowerCase().includes(q) || e.code_uai.toLowerCase().includes(q) || (e.ville ?? "").toLowerCase().includes(q);
  });

  function selectEtab(e: EtablissementItem) {
    setEtablissement(e.nom);
    setCodeUai(e.code_uai);
    setSearchEtab(`${e.nom} (${e.code_uai})${e.ville ? ` — ${e.ville}` : ""}`);
    setShowEtabList(false);
  }

  async function submit() {
    setLoading(true); setError("");
    try {
      const created = await post<Examinateur & IdentifiantsGeneres>("examinateurs/", {
        nom: nom.trim().toUpperCase(), prenom: prenom.trim(), email: email.trim(),
        telephone: telephone.trim() || null,
        matieres: selectedMatieres,
        code_uai: codeUai.trim() || null,
        etablissement: etablissement.trim() || null,
      });
      await patch(`examinateurs/${created.id}/plannings/${planningId}`, { actif: true });
      onCreated(created);
    } catch (e: unknown) { setError(e instanceof Error ? e.message : "Erreur"); }
    finally { setLoading(false); }
  }

  return (
    <div className="overflow-y-auto h-full">
      <div className="flex items-center justify-between px-6 pt-5 pb-4 border-b sticky top-0 bg-white z-10">
        <h3 className="text-lg font-semibold">Nouvel examinateur</h3>
        <button onClick={onCancel} aria-label="Fermer" className="p-1 text-gray-700 hover:text-black transition"><X className="h-4 w-4" /></button>
      </div>
      <div className="px-6 py-5 space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Nom *"><Input value={nom} onChange={(e) => setNom(e.target.value)} placeholder="MARTIN" /></Field>
          <Field label="Prénom *"><Input value={prenom} onChange={(e) => setPrenom(e.target.value)} placeholder="Sophie" /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Email *"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="s.martin@…" /></Field>
          <Field label="Téléphone"><Input value={telephone} onChange={(e) => setTelephone(e.target.value)} placeholder="06 12 34 56 78" /></Field>
        </div>
        <Field label="Établissement">
          <div className="relative">
            <Input
              value={searchEtab}
              onChange={(e) => { setSearchEtab(e.target.value); setShowEtabList(true); if (!e.target.value) { setEtablissement(""); setCodeUai(""); } }}
              onFocus={() => setShowEtabList(true)}
              onBlur={() => setTimeout(() => setShowEtabList(false), 150)}
              placeholder={etablissements.length === 0 ? "Aucun établissement — saisir manuellement" : "Rechercher un établissement…"}
            />
            {showEtabList && filteredEtabs.length > 0 && (
              <div className="absolute z-50 mt-1 w-full bg-white border rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {filteredEtabs.slice(0, 50).map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    onMouseDown={() => selectEtab(e)}
                    className="w-full text-left px-3 py-2 text-sm hover:bg-blue-50 border-b last:border-0"
                  >
                    <span className="font-medium">{e.nom}</span>
                    <span className="text-gray-800 ml-2 text-xs">{e.code_uai}{e.ville ? ` — ${e.ville}` : ""}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          {etablissements.length === 0 && (
            <p className="text-xs text-amber-600 mt-1">Aucun établissement enregistré. Importez une liste UAI dans Paramétrages.</p>
          )}
        </Field>
        <Field label="Code UAI"><Input value={codeUai} onChange={(e) => setCodeUai(e.target.value)} placeholder="ex. 0750001A" /></Field>
        <Field label="Matière(s) *">
          <MatieresCheckboxes selected={selectedMatieres} onChange={setSelectedMatieres} matieres={matieres} />
        </Field>
        <ErrorMsg msg={error} />
        <div className="flex gap-2">
          <Btn label={loading ? "Création…" : "Créer et générer identifiants"} icon={Plus} onClick={submit}
            disabled={loading || !nom || !prenom || !email} />
          <Btn label="Annuler" onClick={onCancel} variant="ghost" />
        </div>
      </div>
    </div>
  );
}

// ── Section principale Examinateurs ──────────────────────────────────────────

export function ExaminateursSection() {
  const toast = useToast();
  const confirm = useConfirm();
  const intention = useIntentionAffectation("examinateur");
  const [plannings, setPlannings] = useState<Planning[]>([]);
  const [selectedPlanningId, setSelectedPlanningId] = useState<number | null>(intention?.planningId ?? null);
  const [examinateurs, setExaminateurs] = useState<Examinateur[]>([]);
  const [selectedEx, setSelectedEx] = useState<Examinateur | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showImportEx, setShowImportEx] = useState(false);
  const [identifiantsCrees, setIdentifiantsCrees] = useState<IdentifiantsGeneres | null>(null);
  const [loading, setLoading] = useState(false);
  const [filterActif, setFilterActif] = useFiltre<"tous" | "actif" | "inactif">("examinateurs:actif", "tous");
  // Recherche globale : fiche de l'examinateur à ouvrir dès le chargement de la liste
  const [exRecherche] = useState(() => intentions.examinateur);
  useEffect(() => { if (exRecherche) intentions.examinateur = null; }, [exRecherche]);
  const exAOuvrir = useRef<number | null>(exRecherche?.id ?? null);
  const [searchEx, setSearchEx] = useFiltre("examinateurs:recherche", exRecherche?.nom ?? "", undefined, !!exRecherche);
  const [filterMatiereEx, setFilterMatiereEx] = useFiltre("examinateurs:matiere", "");
  const [filterEtabEx, setFilterEtabEx] = useFiltre("examinateurs:etab", "");
  const [tab, setTab] = useFiltre<"fiche" | "affectation">("examinateurs:onglet", intention ? "affectation" : "fiche", undefined, !!intention);

  useEffect(() => {
    get<Planning[]>("plannings/").then((ps) => {
      setPlannings(ps);
      if (ps.length > 0) setSelectedPlanningId((cur) => cur ?? planningMemorise(ps) ?? ps[0].id);
    }).catch(erreurChargement);
  }, []);
  useEffect(() => memoriserPlanning(selectedPlanningId), [selectedPlanningId]);

  const loadExaminateurs = useCallback(async () => {
    if (!selectedPlanningId) return;
    setLoading(true);
    try {
      const data = await get<Examinateur[]>(`examinateurs/?planning_id=${selectedPlanningId}`);
      setExaminateurs(data);
      const id = exAOuvrir.current;
      exAOuvrir.current = null;
      setSelectedEx((prev) => {
        const cible = prev?.id ?? id;
        return cible != null ? (data.find((e) => e.id === cible) ?? null) : null;
      });
    } finally { setLoading(false); }
  }, [selectedPlanningId]);

  useEffect(() => { loadExaminateurs(); }, [loadExaminateurs]);

  const matieresEx = [...new Set(examinateurs.flatMap((ex) => ex.matieres))].sort((a, b) => a.localeCompare(b, "fr"));
  const etabsEx = [...new Set(examinateurs.map((ex) => ex.etablissement).filter((e): e is string => !!e))]
    .sort((a, b) => a.localeCompare(b, "fr"));
  const filtresExActifs = filterActif !== "tous" || !!searchEx.trim() || !!filterMatiereEx || !!filterEtabEx;

  const filtered = examinateurs.filter((ex) => {
    const actifOk = filterActif === "tous" ? true
      : filterActif === "actif" ? ex.actif_planning === true
      : ex.actif_planning !== true;
    if (!actifOk) return false;
    if (filterMatiereEx === "__aucune") { if (ex.matieres.length > 0) return false; }
    else if (filterMatiereEx && !ex.matieres.includes(filterMatiereEx)) return false;
    if (filterEtabEx === "__aucun") { if (ex.etablissement) return false; }
    else if (filterEtabEx && ex.etablissement !== filterEtabEx) return false;
    if (!searchEx.trim()) return true;
    const q = searchEx.trim().toLowerCase();
    return contientMots(`${ex.nom} ${ex.prenom} ${ex.email} ${ex.etablissement ?? ""}`, q);
  });

  // Sélection multiple pour la suppression groupée
  const [selection, setSelection] = useState<Set<number>>(new Set());
  const nbSelection = filtered.filter((ex) => selection.has(ex.id)).length;
  const toutSelectionne = filtered.length > 0 && nbSelection === filtered.length;
  const basculerSelection = (id: number) => setSelection((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const basculerTout = () => setSelection((prev) => {
    const next = new Set(prev);
    if (toutSelectionne) filtered.forEach((ex) => next.delete(ex.id));
    else filtered.forEach((ex) => next.add(ex.id));
    return next;
  });
  const supprimerSelection = async () => {
    const ids = filtered.filter((ex) => selection.has(ex.id)).map((ex) => ex.id);
    if (ids.length === 0) return;
    if (!await confirm(
      `Supprimer définitivement ${ids.length} examinateur${ids.length > 1 ? "s" : ""} ? Ils seront retirés de tous les plannings et de leurs épreuves.`,
      { confirmLabel: "Supprimer", danger: true }
    )) return;
    try {
      const res = await post<{ deleted: number }>("examinateurs/supprimer-selection", { ids });
      toast.success(`${res.deleted} examinateur${res.deleted > 1 ? "s" : ""} supprimé${res.deleted > 1 ? "s" : ""}`);
      setSelection(new Set());
      if (selectedEx && ids.includes(selectedEx.id)) setSelectedEx(null);
      loadExaminateurs();
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : String(e)); }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <GraduationCap className="h-5 w-5 text-[#C62828]" />
          <h2 className="text-lg font-semibold">Examinateurs</h2>
        </div>
        <div className="flex items-center gap-2">
          <select
            className="border rounded-lg px-3 py-2 text-sm"
            value={selectedPlanningId ?? ""}
            onChange={(e) => {
              setSelectedPlanningId(e.target.value ? Number(e.target.value) : null);
              setSelectedEx(null); setShowCreate(false);
            }}
          >
            <option value="">— Sélectionner un planning —</option>
            {plannings.map((p) => <option key={p.id} value={p.id}>{p.nom}</option>)}
          </select>
          {selectedPlanningId && (
            <Btn label="Importer" icon={Upload} small variant="ghost" onClick={() => setShowImportEx(true)} />
          )}
        </div>
      </div>

      {/* Onglets */}
      {selectedPlanningId && (
        <div className="flex gap-1 border-b border-black/10">
          {(["fiche", "affectation"] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)}
              className={`px-4 py-2 text-sm font-medium rounded-t-lg transition -mb-px border border-b-0 ${
                tab === t ? "bg-white border-black/10 text-black" : "border-transparent text-gray-700 hover:text-black"
              }`}
            >
              {t === "fiche" ? "Fiches" : "Affectation aux épreuves"}
            </button>
          ))}
        </div>
      )}

      {selectedPlanningId && tab === "affectation" && (
        <AffectationTab
          planningId={selectedPlanningId}
          examinateurs={examinateurs}
          filtresInitiaux={intention}
          onOuvrirExaminateur={(id) => {
            const ex = examinateurs.find((x) => x.id === id);
            if (!ex) return;
            // Filtres de la liste vidés : sinon la fiche pourrait être masquée
            setSearchEx(""); setFilterMatiereEx(""); setFilterEtabEx(""); setFilterActif("tous");
            setSelectedEx(ex);
            setTab("fiche");
          }}
        />
      )}

      {selectedPlanningId && tab === "fiche" && (
        <div className="flex bg-white rounded-xl shadow-sm overflow-hidden border" style={{ minHeight: 560 }}>
          {/* Colonne gauche : liste */}
          <div className="w-56 shrink-0 border-r flex flex-col">
            <div className="p-3 border-b space-y-2">
              <div className="flex rounded-lg border overflow-hidden text-xs w-full">
                {(["tous", "actif", "inactif"] as const).map((f) => (
                  <button key={f} onClick={() => setFilterActif(f)}
                    className={`flex-1 py-1.5 transition ${filterActif === f ? "bg-black text-white" : "bg-white text-gray-800 hover:bg-black/5"}`}
                  >
                    {f === "tous" ? "Tous" : f === "actif" ? "Actifs" : "Inact."}
                  </button>
                ))}
              </div>
              <input aria-label="Nom, e-mail, établissement"
                type="text"
                placeholder="Nom, e-mail, établissement…"
                value={searchEx}
                onChange={(e) => setSearchEx(e.target.value)}
                className="w-full border border-black/15 rounded-lg px-2.5 py-1.5 text-xs text-gray-900 focus:outline-none focus:ring-2 focus:ring-red-300"
              />
              <select
                value={filterMatiereEx}
                onChange={(e) => setFilterMatiereEx(e.target.value)}
                className="w-full border border-black/15 rounded-lg px-2 py-1.5 text-xs text-gray-900 bg-white"
                title="Matière"
              >
                <option value="">Toutes les matières</option>
                {matieresEx.map((m) => <option key={m} value={m}>{m}</option>)}
                <option value="__aucune">— Sans matière —</option>
              </select>
              <select
                value={filterEtabEx}
                onChange={(e) => setFilterEtabEx(e.target.value)}
                className="w-full border border-black/15 rounded-lg px-2 py-1.5 text-xs text-gray-900 bg-white"
                title="Établissement"
              >
                <option value="">Tous les établissements</option>
                {etabsEx.map((et) => <option key={et} value={et}>{et}</option>)}
                <option value="__aucun">— Sans établissement —</option>
              </select>
              <div className="flex items-center justify-between text-[11px] text-gray-800">
                <label className="inline-flex items-center gap-1.5 cursor-pointer" title="Tout sélectionner (liste filtrée)">
                  <input type="checkbox" checked={toutSelectionne} onChange={basculerTout} disabled={filtered.length === 0} className="accent-[#C62828] cursor-pointer" />
                  {filtered.length} / {examinateurs.length} examinateur{examinateurs.length > 1 ? "s" : ""}
                </label>
                {filtresExActifs && (
                  <button
                    onClick={() => { setFilterActif("tous"); setSearchEx(""); setFilterMatiereEx(""); setFilterEtabEx(""); }}
                    className="text-[#C62828] hover:underline"
                  >
                    Réinitialiser
                  </button>
                )}
              </div>
            </div>
            <div className="flex-1 overflow-y-auto divide-y">
              {loading ? <div className="p-4 text-center"><Spinner /></div> :
               filtered.length === 0 ? <p className="text-xs text-gray-700 text-center p-4">Aucun examinateur</p> :
               filtered.map((ex) => (
                <div
                  key={ex.id}
                  className={`flex items-center transition border-l-2 ${
                    selectedEx?.id === ex.id
                      ? "bg-[#C62828]/8 border-[#C62828]"
                      : selection.has(ex.id) ? "bg-red-50/60 border-transparent" : "hover:bg-black/[0.02] border-transparent"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={selection.has(ex.id)}
                    onChange={() => basculerSelection(ex.id)}
                    aria-label={`Sélectionner ${ex.prenom} ${ex.nom}`}
                    className="ml-3 shrink-0 accent-[#C62828] cursor-pointer"
                  />
                  <button
                    onClick={() => { setSelectedEx(ex); setShowCreate(false); }}
                    className={`flex-1 min-w-0 text-left pl-2 pr-3 py-2.5 text-sm flex items-center gap-2 ${selectedEx?.id === ex.id ? "text-[#C62828]" : "text-black"}`}
                  >
                    <span className={`h-2 w-2 rounded-full shrink-0 ${ex.actif_planning === true ? "bg-green-500" : ex.actif_planning === false ? "bg-orange-400" : "bg-black/15"}`} />
                    <div className="min-w-0">
                      <p className="line-clamp-2 break-words font-medium text-sm" title={`${ex.prenom} ${ex.nom}`}>{ex.prenom} {ex.nom}</p>
                      <p className="truncate text-xs text-gray-700">{ex.matieres.join(", ") || "—"}</p>
                    </div>
                  </button>
                </div>
              ))}
            </div>
            {nbSelection > 0 && (
              <div className="p-3 border-t bg-red-50 space-y-2">
                <div className="flex items-center justify-between text-xs text-gray-900">
                  <span className="font-medium">{nbSelection} sélectionné{nbSelection > 1 ? "s" : ""}</span>
                  <button onClick={() => setSelection(new Set())} className="underline hover:text-black">Désélectionner</button>
                </div>
                <button
                  onClick={supprimerSelection}
                  className="w-full flex items-center justify-center gap-1.5 text-sm text-white bg-[#C62828] rounded-lg py-2 hover:bg-[#B71C1C] transition font-medium"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Supprimer la sélection
                </button>
              </div>
            )}
            <div className="p-3 border-t">
              <button
                onClick={() => { setShowCreate(true); setSelectedEx(null); }}
                className="w-full flex items-center justify-center gap-1.5 text-sm text-[#C62828] border border-[#C62828]/30 rounded-lg py-2 hover:bg-[#C62828]/5 transition font-medium"
              >
                <Plus className="h-3.5 w-3.5" /> Nouvel examinateur
              </button>
            </div>
          </div>

          {/* Panneau droit : fiche ou création */}
          <div className="flex-1 min-w-0">
            {showCreate ? (
              <CreateExaminateurForm
                planningId={selectedPlanningId}
                onCreated={(res) => {
                  setShowCreate(false);
                  toast.success("Examinateur créé");
                  setIdentifiantsCrees(res);
                  loadExaminateurs();
                }}
                onCancel={() => setShowCreate(false)}
              />
            ) : selectedEx ? (
              <ExaminateurFiche
                key={selectedEx.id}
                ex={selectedEx}
                planningId={selectedPlanningId}
                onUpdated={(updated) => {
                  setExaminateurs((prev) => prev.map((e) => e.id === updated.id ? updated : e));
                  setSelectedEx(updated);
                }}
                onDeleted={() => { setSelectedEx(null); loadExaminateurs(); }}
              />
            ) : (
              <div className="flex flex-col items-center justify-center h-full text-gray-700 gap-3 py-16">
                <GraduationCap className="h-12 w-12" />
                <p className="text-sm text-gray-700">Sélectionnez un examinateur ou créez-en un nouveau</p>
              </div>
            )}
          </div>
        </div>
      )}

      {identifiantsCrees && <CredentialsModal {...identifiantsCrees} onClose={() => setIdentifiantsCrees(null)} />}

      <ImportExcelModal
        open={showImportEx}
        onClose={() => setShowImportEx(false)}
        title="Importer des examinateurs"
        libelle="examinateur"
        templateUrl={`/api/backend/excel/examinateurs/template`}
        uploadUrl={`/api/backend/excel/plannings/${selectedPlanningId}/examinateurs/import`}
        onSuccess={loadExaminateurs}
        resultRenderer={(r) => (r.examinateurs?.length > 0 || r.deja_presents?.length > 0) && (
          <div className="mt-3 max-h-48 overflow-y-auto space-y-2">
            {r.examinateurs?.length > 0 && (
              <div>
                <p className="text-xs font-medium text-green-800 mb-1">Examinateurs créés :</p>
                <table className="w-full text-xs text-gray-900">
                  <thead><tr>
                    <th className="text-left text-green-800">Nom</th>
                    <th className="text-left text-green-800">Matières</th>
                  </tr></thead>
                  <tbody>
                    {r.examinateurs.map((e: {id: number; prenom: string; nom: string; matieres: string[]}) => (
                      <tr key={e.id}>
                        <td>{e.prenom} {e.nom}</td>
                        <td>{e.matieres.join(", ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {r.deja_presents?.length > 0 && (
              <div>
                <p className="text-xs font-medium text-gray-900 mb-1">Déjà enregistrés dans la base, tous plannings confondus (non recréés, associés à ce planning) :</p>
                <ul className="text-xs text-gray-900 space-y-0.5">
                  {r.deja_presents.map((x: { id: number; prenom: string; nom: string; email: string }) => (
                    <li key={x.id}>{x.prenom} {x.nom} — {x.email}</li>
                  ))}
                </ul>
              </div>
            )}
            {r.emails_programmes > 0 && (
              <p className="text-xs text-gray-900">
                Les identifiants sont envoyés par email à {r.emails_programmes} examinateur{r.emails_programmes > 1 ? "s" : ""}.
              </p>
            )}
          </div>
        )}
      />
    </div>
  );
}
