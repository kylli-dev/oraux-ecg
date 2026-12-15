"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { useToast, useConfirm } from "../Toast";
import { Plus, Trash2, RotateCcw, Loader2, Check, CheckCircle2, Building2, AlertTriangle, ChevronRight } from "lucide-react";
import {
  Btn,
  EpreuveFlat,
  Modal,
  Planning,
  RED,
  del,
  get,
  memoriserPlanning,
  patch,
  planningMemorise,
  post,
  put,
  useFiltre,
  useIntentionAffectation,
  erreurChargement,
} from "./commun";

type Salle = {
  id: number;
  intitule: string;
  active: boolean;
};

// Barre de défilement horizontal dupliquée EN HAUT du tableau, synchronisée avec le
// défilement natif du bas — pour un tableau haut (beaucoup de créneaux), la barre de
// défilement du navigateur ne se voit qu'en bas, après avoir déjà tout parcouru
// verticalement. Cette barre du haut reste visible dès l'arrivée sur la section.
//
// En-tête du tableau toujours visible à la descente (position sticky) : un conteneur à
// défilement horizontal capte aussi le sticky vertical. Quand le tableau tient en largeur
// (cas courant), il n'y a donc pas de défilement horizontal, et l'en-tête reste collé en
// haut de l'écran. Quand il déborde (écran étroit), le tableau défile dans un cadre de la
// hauteur de l'écran, en haut duquel l'en-tête reste collé.
function SyncedScrollX({ children }: { children: React.ReactNode }) {
  const topRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const [scrollWidth, setScrollWidth] = useState(0);
  const [deborde, setDeborde] = useState(false);
  const [dragging, setDragging] = useState(false);
  const syncing = useRef(false);
  // startX/startScrollLeft : origine du glisser. moved : distance parcourue, pour
  // distinguer un simple clic (sur une case à cocher, un menu déroulant...) d'un
  // véritable glisser — sans ce seuil, cliquer sur "Salle d'examen" pour l'ouvrir
  // se ferait passer pour un (micro) déplacement et perturberait le clic normal.
  const drag = useRef({ active: false, startX: 0, startScrollLeft: 0, moved: 0 });

  useEffect(() => {
    const el = bottomRef.current;
    if (!el) return;
    const update = () => {
      // Largeur du tableau lui-même : fiable que le cadre défile ou non
      const largeur = Math.ceil((el.firstElementChild as HTMLElement | null)?.getBoundingClientRect().width ?? el.scrollWidth);
      setScrollWidth(largeur);
      setDeborde(largeur > el.clientWidth + 1);
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  });

  const syncFrom = (source: "top" | "bottom") => {
    if (syncing.current) return;
    syncing.current = true;
    if (source === "top" && topRef.current && bottomRef.current) {
      bottomRef.current.scrollLeft = topRef.current.scrollLeft;
    } else if (source === "bottom" && topRef.current && bottomRef.current) {
      topRef.current.scrollLeft = bottomRef.current.scrollLeft;
    }
    syncing.current = false;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Ne démarre pas le glisser depuis un contrôle interactif (case à cocher, menu
    // déroulant, bouton...) : ceux-ci doivent garder un clic normal, sans interférence.
    const target = e.target as HTMLElement;
    if (target.closest("select, input, button, option, a")) return;
    if (!bottomRef.current) return;
    drag.current = { active: true, startX: e.clientX, startScrollLeft: bottomRef.current.scrollLeft, moved: 0 };
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current.active || !bottomRef.current) return;
    const dx = e.clientX - drag.current.startX;
    drag.current.moved = Math.max(drag.current.moved, Math.abs(dx));
    if (drag.current.moved > 3) setDragging(true);
    bottomRef.current.scrollLeft = drag.current.startScrollLeft - dx;
  };
  const endDrag = () => {
    drag.current.active = false;
    setDragging(false);
  };

  return (
    <>
      <div
        ref={topRef}
        onScroll={() => syncFrom("top")}
        className={`overflow-x-auto overflow-y-hidden ${deborde ? "" : "hidden"}`}
        style={{ height: 12 }}
      >
        <div style={{ width: scrollWidth, height: 1 }} />
      </div>
      <div
        ref={bottomRef}
        onScroll={() => syncFrom("bottom")}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerLeave={endDrag}
        className={deborde
          ? `overflow-auto max-h-[calc(100vh-6rem-var(--h-filtres,0px))] [--decal-thead:0px] ${dragging ? "cursor-grabbing select-none" : "cursor-grab"}`
          : "overflow-x-clip"}
      >
        {children}
      </div>
    </>
  );
}

export function SallesSection() {
  const toast = useToast();
  const confirm = useConfirm();
  const intentionSalle = useIntentionAffectation("salle");
  const intentionSurv = useIntentionAffectation("surveillant");
  const intention = intentionSalle ?? intentionSurv;
  const [plannings, setPlannings] = useState<Planning[]>([]);
  const [planningId, setPlanningId] = useState<number | "">(intention?.planningId ?? "");
  const [salles, setSalles] = useState<Salle[]>([]);
  const [epreuves, setEpreuves] = useState<EpreuveFlat[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState<number | null>(null);
  const [newSalle, setNewSalle] = useState("");
  const [addingS, setAddingS] = useState(false);
  const [addErr, setAddErr] = useState("");
  const [filterMatiere, setFilterMatiere] = useFiltre("salles:matiere", intention?.matiere ?? "", planningId, !!intention);
  // Fourchette de dates (du … au …) et fenêtre horaire (début du créneau de … à …),
  // bornes incluses ; "" = pas de borne. Une intention cible un jour / une heure précis.
  const [filterDateDu, setFilterDateDu] = useFiltre("salles:dateDu", intention?.date ?? "", planningId, !!intention);
  const [filterDateAu, setFilterDateAu] = useFiltre("salles:dateAu", intention?.date ?? "", planningId, !!intention);
  const [filterHeureDe, setFilterHeureDe] = useFiltre("salles:heureDe", intention?.heure ?? "", planningId, !!intention);
  const [filterHeureA, setFilterHeureA] = useFiltre("salles:heureA", intention?.heure ?? "", planningId, !!intention);
  // "" = toutes, "none" = non affectée, sinon l'id de la salle (en string)
  const [filterSalle, setFilterSalle] = useFiltre("salles:salle", intentionSalle && !intentionSalle.affectee ? "none" : "", planningId, !!intention);
  // "" = tous, "none" = sans surveillant (ni 1er ni 2ᵉ), sinon l'id du surveillant
  const [filterSurvSalle, setFilterSurvSalle] = useFiltre("salles:surveillant", intentionSurv && !intentionSurv.affectee ? "none" : "", planningId, !!intention);
  // "" = tous, "__sans" = journées sans numéro de triplet, sinon le triplet (« T5 »)
  const [filterTriplet, setFilterTriplet] = useFiltre("salles:triplet", "", planningId, !!intention);
  // Ne montrer que les doublons (créneau avec plusieurs épreuves en parallèle) dont les
  // salles ne sont pas toutes distinctes — pas encore vérifiés/différenciés, donc à risque
  // (2 candidats pourraient se retrouver affectés à la même salle physique).
  const [filterAVerifier, setFilterAVerifier] = useFiltre("salles:averifier", false, planningId, !!intention);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkSalleId, setBulkSalleId] = useState<string>("");
  const [bulkSallePrepId, setBulkSallePrepId] = useState<string>("");
  // Salle parallèle visée par l'affectation groupée : "" = toutes, sinon le rang (#1, #2…)
  const [bulkRang, setBulkRang] = useState("");
  // Surveillants de l'affectation groupée : "" = inchangé, "null" = aucun, sinon l'id
  const [bulkSurvId, setBulkSurvId] = useState<string>("");
  const [bulkSurv2Id, setBulkSurv2Id] = useState<string>("");
  // Mode « #1, #2… en une fois » (bulkRang === "par") : un choix par salle parallèle.
  // Valeurs comme ci-dessus : "" = inchangé, "null" = aucun, sinon l'id
  type ChoixRang = { salle: string; prep: string; surv: string; surv2: string };
  const [choixParRang, setChoixParRang] = useState<Record<number, ChoixRang>>({});
  // Salles par défaut
  // `jury` : rang du jury (1 = seul jury ou jury #1 d'une journée dédoublée, 2 = jury #2…).
  // Un jury sans ligne ne reçoit rien : il n'hérite pas du jury #1 (même salle au même moment).
  type SalleDefaut = { matiere: string; jury: number; salle_id: number | null; salle_preparation_id: number | null; surveillant_id: number | null; surveillant2_id: number | null };
  type SurveillantItem = { id: number; nom: string; prenom: string; actif: boolean };
  const [defaults, setDefaults] = useState<SalleDefaut[]>([]);
  // Tableau tel qu'enregistré : une valeur présente ici et vidée dans `defaults` sera
  // retirée des épreuves qui l'ont encore (voir apply_salle_defaults)
  const [defautsEnregistres, setDefautsEnregistres] = useState<SalleDefaut[]>([]);
  // Bloc « Salles par défaut » replié par défaut (outil de remplissage, peu utilisé ensuite)
  const [defautsOuverts, setDefautsOuverts] = useState(false);
  // « Appliquer » ne remplit que les épreuves vides, sauf si cette case est cochée
  const [remplacerAffectees, setRemplacerAffectees] = useState(false);
  // Réinitialisation : quoi vider, et sur quelles épreuves
  const [showReinit, setShowReinit] = useState(false);
  // Filtres secondaires repliés (comme Examinateurs > Affectation) ; toujours affichés
  // quand l'un d'eux est actif, pour qu'aucun filtre ne réduise la liste en étant caché
  const [plusDeFiltres, setPlusDeFiltres] = useState(false);
  const [reinitChamps, setReinitChamps] = useState({ salle_id: true, salle_preparation_id: true, surveillant_id: false, surveillant2_id: false });
  const [reinitDefauts, setReinitDefauts] = useState(true);
  const [reinitPortee, setReinitPortee] = useState<"tout" | "affiches">("tout");
  const [reinitEnCours, setReinitEnCours] = useState(false);
  const [savingDefaults, setSavingDefaults] = useState(false);
  const [surveillants, setSurveillants] = useState<SurveillantItem[]>([]);
  const [toutesIncoherences, setToutesIncoherences] = useState(false);
  const [groupeOuvert, setGroupeOuvert] = useState<string | null>(null);
  // Barre de filtres figée en haut à la descente : sa hauteur (variable selon le retour
  // à la ligne des filtres) décale les bandeaux de date et les en-têtes de tableau
  const barreFigeeRef = useRef<HTMLDivElement>(null);
  const [hFiltres, setHFiltres] = useState(0);
  useEffect(() => {
    const el = barreFigeeRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHFiltres(Math.ceil(el.getBoundingClientRect().height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const reloadSalles = useCallback(() => {
    get<Salle[]>("parametrages/salles/").then(setSalles).catch(erreurChargement);
  }, []);

  useEffect(() => {
    get<Planning[]>("plannings/").then((ps) => {
      setPlannings(ps);
      setPlanningId((cur) => cur || planningMemorise(ps) || cur);
    }).catch(erreurChargement);
    reloadSalles();
  }, [reloadSalles]);
  useEffect(() => memoriserPlanning(planningId), [planningId]);

  useEffect(() => {
    if (!planningId) { setEpreuves([]); setDefaults([]); setSurveillants([]); return; }
    setLoading(true);
    Promise.all([
      get<EpreuveFlat[]>(`plannings/${planningId}/epreuves`),
      get<SalleDefaut[]>(`plannings/${planningId}/salle-defaults`),
      get<SurveillantItem[]>(`surveillants/?planning_id=${planningId}`),
    ])
      .then(([eps, defs, survs]) => { setEpreuves(eps); setDefaults(defs); setDefautsEnregistres(defs); setSurveillants(survs); })
      .catch(erreurChargement)
      .finally(() => setLoading(false));
  }, [planningId]);

  async function saveDefaults() {
    if (!planningId) return;
    setSavingDefaults(true);
    try {
      const saved = await put<SalleDefaut[]>(`plannings/${planningId}/salle-defaults`, defaults);
      setDefaults(saved);
      toast.success("Défauts enregistrés");
    } catch (e) { toast.error(e instanceof Error ? e.message : "Erreur"); }
    finally { setSavingDefaults(false); }
  }

  async function applyDefaults() {
    if (!planningId) return;
    if (remplacerAffectees && !await confirm(
      "Remplacer aussi les salles et surveillants déjà affectés ? Les changements faits à la main sur les épreuves à venir (salle changée à la dernière minute…) seront écrasés. Les épreuves passées ne sont pas modifiées.",
      { confirmLabel: "Remplacer", danger: true },
    )) return;
    setSavingDefaults(true);
    try {
      // Enregistre le tableau et l'applique en une requête ; « — Aucune — » à la place d'une
      // valeur enregistrée retire cette valeur des épreuves qui l'ont encore. Sans
      // « remplacer », seules les épreuves à venir encore vides sont remplies.
      const r = await post<{ updated: number; retirees?: number; gardees?: number; renseignes?: number }>(
        `plannings/${planningId}/salle-defaults/apply`, { defauts: defaults, remplacer: remplacerAffectees }
      );
      const retirees = r.retirees ?? 0;
      const gardees = r.gardees ?? 0;
      const noteGardees = gardees ? ` ${gardees} épreuve(s) déjà affectée(s) autrement ont été laissées telles quelles.` : "";
      if (r.updated === 0) {
        toast.success((r.renseignes
          ? "Aucune épreuve à venir à remplir."
          : "Aucune épreuve modifiée : le tableau est vide.") + noteGardees);
      } else {
        toast.success(`${r.updated} épreuve(s) modifiée(s)${retirees ? `, dont ${retirees} vidée(s) des valeurs retirées du tableau` : ""}.${noteGardees}`);
      }
      setRemplacerAffectees(false);
      const [eps, defs] = await Promise.all([
        get<EpreuveFlat[]>(`plannings/${planningId}/epreuves`),
        get<SalleDefaut[]>(`plannings/${planningId}/salle-defaults`),
      ]);
      setEpreuves(eps);
      setDefaults(defs);
      setDefautsEnregistres(defs);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Erreur"); }
    finally { setSavingDefaults(false); }
  }

  // Affectation d'UNE SEULE épreuve — nécessaire pour le dédoublement de jury : avec
  // plusieurs salles en parallèle sur le même créneau, chaque salle doit pouvoir recevoir
  // une salle physique différente, pas la même pour toutes (l'affectation groupée reste
  // possible en sélectionnant le créneau puis en utilisant la barre "Modifications
  // ponctuelles" plus haut, qui vise elle toutes les épreuves du groupe à la fois).
  async function assignSalleSingle(
    epreuveId: number,
    field: "salle_id" | "salle_preparation_id" | "surveillant_id" | "surveillant2_id",
    value: number | null
  ) {
    setSaving(epreuveId);
    try {
      await patch(`plannings/${planningId}/epreuves/${epreuveId}`, { [field]: value });
      setEpreuves((prev) =>
        prev.map((e) => {
          if (e.id !== epreuveId) return e;
          if (field === "surveillant_id" || field === "surveillant2_id") {
            const surv = surveillants.find((s) => s.id === value) ?? null;
            const nomField = field === "surveillant_id" ? "surveillant_nom" : "surveillant2_nom";
            const prenomField = field === "surveillant_id" ? "surveillant_prenom" : "surveillant2_prenom";
            return { ...e, [field]: value, [nomField]: surv?.nom ?? null, [prenomField]: surv?.prenom ?? null };
          }
          const intituleField = field === "salle_id" ? "salle_intitule" : "salle_preparation_intitule";
          const salle = salles.find((s) => s.id === value) ?? null;
          // Changer la salle d'examen annule une éventuelle validation de doublon
          // antérieure — jamais l'inverse (voir estAVerifier / patch_epreuve).
          const verifieePatch = field === "salle_id" ? { salle_verifiee: false } : {};
          return { ...e, [field]: value, [intituleField]: salle?.intitule ?? null, ...verifieePatch };
        })
      );
    } finally {
      setSaving(null);
    }
  }

  // Validation explicite d'un doublon : seule action qui fait disparaître le groupe du
  // filtre "Doublons à vérifier" — jamais un simple choix de salle dans la liste.
  async function validerGroupe(epreuveIds: number[]) {
    setSaving(-1);
    try {
      await post(`plannings/${planningId}/epreuves/affecter-groupe`, { epreuve_ids: epreuveIds, salle_verifiee: true });
      setEpreuves((prev) => prev.map((e) => (epreuveIds.includes(e.id) ? { ...e, salle_verifiee: true } : e)));
      toast.success("Doublon validé");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erreur");
    } finally {
      setSaving(null);
    }
  }

  async function createSalle() {
    if (!newSalle.trim()) return;
    setAddingS(true); setAddErr("");
    try {
      const s = await post<Salle>("parametrages/salles/", { intitule: newSalle.trim(), active: true });
      setSalles((prev) => [...prev, s].sort((a, b) => a.intitule.localeCompare(b.intitule)));
      setNewSalle("");
    } catch (e: unknown) {
      setAddErr(e instanceof Error ? e.message : "Erreur");
    } finally {
      setAddingS(false);
    }
  }

  async function toggleSalle(s: Salle) {
    await patch(`parametrages/salles/${s.id}`, { active: !s.active });
    setSalles((prev) => prev.map((x) => (x.id === s.id ? { ...x, active: !x.active } : x)));
  }

  async function deleteSalle(id: number) {
    if (!await confirm("Supprimer cette salle ?", { confirmLabel: "Supprimer", danger: true })) return;
    await del(`parametrages/salles/${id}`);
    toast.success("Salle supprimée");
    setSalles((prev) => prev.filter((s) => s.id !== id));
  }

  const choixVide = (c: ChoixRang) => c.salle === "" && c.prep === "" && c.surv === "" && c.surv2 === "";
  const choixDuRang = (r: number): ChoixRang => choixParRang[r] ?? { salle: "", prep: "", surv: "", surv2: "" };
  function setChoixRang(r: number, patch: Partial<ChoixRang>) {
    setChoixParRang((prev) => ({ ...prev, [r]: { ...choixDuRang(r), ...patch } }));
  }
  const idOuNull = (v: string) => (v === "null" ? null : Number(v));

  async function applyBulkSelection() {
    if (selected.size === 0) return;
    setSaving(-1);
    try {
      // Lots à appliquer : un seul (rang choisi ou toutes les salles), ou un par salle
      // parallèle en mode « #1, #2… en une fois »
      const lots: { rang?: number; garde: (e: EpreuveFlat) => boolean; c: ChoixRang }[] = bulkRang === "par"
        ? Array.from({ length: maxRangSelection }, (_, i) => i + 1)
            .filter((r) => !choixVide(choixDuRang(r)))
            .map((r) => ({ rang: r, garde: (e: EpreuveFlat) => rangParallele.get(e.id) === r, c: choixDuRang(r) }))
        : [{ garde: estDansRang, c: { salle: bulkSalleId, prep: bulkSallePrepId, surv: bulkSurvId, surv2: bulkSurv2Id } }];
      const estSel = (e: EpreuveFlat) => selected.has(`${e.date}||${e.matiere}||${e.heure_debut}`);
      // Une seule requête par lot (une par épreuve et par champ saturait le navigateur :
      // ERR_INSUFFICIENT_RESOURCES)
      for (const { garde, c } of lots) {
        const ids = epreuves.filter((e) => estSel(e) && garde(e)).map((e) => e.id);
        const champs: Record<string, number | null> = {};
        if (c.salle !== "") champs.salle_id = idOuNull(c.salle);
        if (c.prep !== "") champs.salle_preparation_id = idOuNull(c.prep);
        if (c.surv !== "") champs.surveillant_id = idOuNull(c.surv);
        if (c.surv2 !== "") champs.surveillant2_id = idOuNull(c.surv2);
        if (ids.length > 0) await post(`plannings/${planningId}/epreuves/affecter-groupe`, { epreuve_ids: ids, ...champs });
      }
      setEpreuves((prev) =>
        prev.map((e) => {
          if (!estSel(e)) return e;
          const lot = lots.find((l) => l.garde(e));
          if (!lot) return e;
          const { c } = lot;
          const updates: Partial<EpreuveFlat> = {};
          if (c.salle !== "") {
            updates.salle_id = idOuNull(c.salle);
            updates.salle_intitule = salles.find((s) => s.id === Number(c.salle))?.intitule ?? null;
            updates.salle_verifiee = false;
          }
          if (c.prep !== "") {
            updates.salle_preparation_id = idOuNull(c.prep);
            updates.salle_preparation_intitule = salles.find((s) => s.id === Number(c.prep))?.intitule ?? null;
          }
          if (c.surv !== "") {
            const s = c.surv === "null" ? null : surveillants.find((x) => x.id === Number(c.surv)) ?? null;
            updates.surveillant_id = s?.id ?? null;
            updates.surveillant_nom = s?.nom ?? null;
            updates.surveillant_prenom = s?.prenom ?? null;
          }
          if (c.surv2 !== "") {
            const s = c.surv2 === "null" ? null : surveillants.find((x) => x.id === Number(c.surv2)) ?? null;
            updates.surveillant2_id = s?.id ?? null;
            updates.surveillant2_nom = s?.nom ?? null;
            updates.surveillant2_prenom = s?.prenom ?? null;
          }
          return { ...e, ...updates };
        })
      );
      setSelected(new Set());
      setBulkSalleId("");
      setBulkSallePrepId("");
      setBulkSurvId("");
      setBulkSurv2Id("");
      setChoixParRang({});
      setBulkRang("");
      const precision = bulkRang === "par"
        ? ` (salles ${lots.map((l) => `#${l.rang}`).join(", ")})`
        : bulkRang ? ` (salle #${bulkRang} uniquement)` : "";
      toast.success(`Affectation appliquée à ${selected.size} groupe(s)${precision}`);
    } finally {
      setSaving(null);
    }
  }

  // Rang (#1, #2…) de chaque épreuve parmi les salles parallèles de son créneau
  // (même date, matière, heure), calculé sur TOUT le planning : il ne change pas
  // selon les filtres, et c'est le même dans le tableau et l'affectation groupée.
  const rangParallele = new Map<number, number>();
  const tailleCreneau = new Map<string, number>();
  for (const e of epreuves) {
    const k = `${e.date}||${e.matiere}||${e.heure_debut}`;
    const n = (tailleCreneau.get(k) ?? 0) + 1;
    tailleCreneau.set(k, n);
    rangParallele.set(e.id, n);
  }
  const estDansRang = (e: EpreuveFlat) => !bulkRang || bulkRang === "par" || rangParallele.get(e.id) === Number(bulkRang);
  // Rangs proposés dans la barre : jusqu'au plus grand nombre de salles parallèles sélectionnées
  const maxRangSelection = Math.max(0, ...Array.from(selected).map((k) => tailleCreneau.get(k) ?? 0));

  // ── Occupations simultanées ──────────────────────────────────────────────────
  // Une salle d'examen ne reçoit qu'une épreuve à la fois (et ne peut pas servir en même
  // temps de salle de préparation). Un surveillant peut en revanche couvrir plusieurs salles
  // en même temps (surveillant d'étage) : ses autres créneaux sont seulement indiqués.
  // Les salles de préparation peuvent aussi être partagées entre candidats.
  // Calculé sur tout le planning (pas seulement les lignes filtrées) : les choix qui
  // créeraient un conflit sont grisés dans les listes déroulantes.
  const enMin = (h: string | null | undefined) => {
    const [hh, mm] = (h ?? "00:00").slice(0, 5).split(":").map(Number);
    return hh * 60 + (mm || 0);
  };
  const epreuvesParDate = epreuves.reduce<Record<string, EpreuveFlat[]>>((acc, e) => {
    (acc[e.date] ??= []).push(e);
    return acc;
  }, {});
  const seChevauchent = (a1: number, a2: number, b1: number, b2: number) => a1 < b2 && b1 < a2;
  const libelleOccupation = (o: EpreuveFlat) =>
    `${o.matiere} ${o.heure_debut.slice(0, 5)}${(tailleCreneau.get(`${o.date}||${o.matiere}||${o.heure_debut}`) ?? 0) > 1 ? ` #${rangParallele.get(o.id)}` : ""}`;

  type Occupation = { salles: Map<number, string>; prepas: Map<number, string>; survs: Map<number, string> };
  // Ce qui est déjà pris, sur le créneau de chacune des épreuves `cibles`, par les AUTRES
  // épreuves : salles (pour la salle d'examen), salles (pour la préparation), surveillants
  function occupations(cibles: EpreuveFlat[]): Occupation {
    const occ: Occupation = { salles: new Map(), prepas: new Map(), survs: new Map() };
    const ids = new Set(cibles.map((c) => c.id));
    for (const ep of cibles) {
      const d = enMin(ep.heure_debut);
      const f = enMin(ep.heure_fin);
      const p = d - (ep.preparation_minutes ?? 0);
      for (const o of epreuvesParDate[ep.date] ?? []) {
        if (ids.has(o.id)) continue;
        const od = enMin(o.heure_debut);
        const of = enMin(o.heure_fin);
        const op = od - (o.preparation_minutes ?? 0);
        const lib = libelleOccupation(o);
        if (seChevauchent(d, f, od, of)) {
          if (o.salle_id) occ.salles.set(o.salle_id, `examen ${lib}`);
          if (o.surveillant_id) occ.survs.set(o.surveillant_id, lib);
          if (o.surveillant2_id) occ.survs.set(o.surveillant2_id, lib);
        }
        // Salle de préparation d'une autre épreuve pendant le passage de celle-ci
        if (o.salle_preparation_id && op < od && seChevauchent(d, f, op, od) && !occ.salles.has(o.salle_preparation_id)) {
          occ.salles.set(o.salle_preparation_id, `préparation ${lib}`);
        }
        // Salle d'examen d'une autre épreuve pendant la préparation de celle-ci
        if (o.salle_id && p < d && seChevauchent(p, d, od, of)) occ.prepas.set(o.salle_id, `examen ${lib}`);
      }
    }
    return occ;
  }

  // Les cibles se chevauchent-elles entre elles ? (même jour, horaires qui se recouvrent) :
  // une même salle d'examen ou un même surveillant ne peut alors pas leur être donné à toutes
  function ciblesSeChevauchent(cibles: EpreuveFlat[]) {
    const parJour = cibles.reduce<Record<string, EpreuveFlat[]>>((acc, e) => { (acc[e.date] ??= []).push(e); return acc; }, {});
    return Object.values(parJour).some((eps) => {
      const tries = [...eps].sort((a, b) => enMin(a.heure_debut) - enMin(b.heure_debut));
      return tries.some((e, i) => i > 0 && enMin(e.heure_debut) < enMin(tries[i - 1].heure_fin));
    });
  }

  // Options d'une liste : grisées (non sélectionnables) si déjà prises sur le créneau ;
  // la valeur actuelle reste choisie, signalée « conflit » si elle en crée un.
  // bloquer=false (surveillants) : rien n'est grisé, les autres créneaux sont seulement indiqués.
  function optionsOccupees<T extends { id: number }>(liste: T[], libelle: (x: T) => string, prises: Map<number, string>, courant: number | null, toutBloquer = false, bloquer = true) {
    return liste.map((x) => {
      const raison = prises.get(x.id);
      const bloquee = bloquer && x.id !== courant && (toutBloquer || !!raison);
      return (
        <option key={x.id} value={x.id} disabled={bloquee}>
          {libelle(x)}
          {raison ? (!bloquer ? ` — aussi sur ${raison}` : x.id === courant ? ` ⚠ conflit (${raison})` : ` — pris (${raison})`) : ""}
        </option>
      );
    });
  }
  const nomSalle = (x: Salle) => x.intitule;
  // Une même salle ne peut pas être à la fois salle d'examen et salle de préparation :
  // la salle choisie d'un côté est rendue indisponible dans la liste de l'autre
  function avecAutreRole(prises: Map<number, string>, id: number | null | undefined, raison: string) {
    if (!id) return prises;
    const m = new Map(prises);
    if (!m.has(id)) m.set(id, raison);
    return m;
  }
  const idBulk = (v: string) => (v && v !== "null" ? Number(v) : null);
  const nomSurv = (x: SurveillantItem) => `${x.nom} ${x.prenom}`;

  // ── Incohérences ─────────────────────────────────────────────────────────────
  // Cherchées sur tout le planning, quels que soient les filtres : une salle d'examen
  // occupée par deux épreuves qui se recouvrent, ou un examinateur / un surveillant présent
  // sur deux épreuves qui se recouvrent (dans la même salle ou non). Pour un surveillant,
  // c'est une alerte seulement : l'affectation reste possible (surveillant d'étage).
  type Incoherence = { cle: string; groupe: string; date: string; heure: string; texte: string; ids: number[] };
  const incoherences: Incoherence[] = [];
  const motifsParEpreuve = new Map<number, string[]>();
  const nomsExaminateurs = (e: EpreuveFlat) =>
    [
      e.examinateur_id ? `${e.examinateur_nom ?? ""} ${e.examinateur_prenom ?? ""}`.trim() : null,
      e.examinateur2_id ? `${e.examinateur2_nom ?? ""} ${e.examinateur2_prenom ?? ""}`.trim() : null,
    ].filter(Boolean).join(" et ") || "sans examinateur";
  const decrire = (e: EpreuveFlat, avec: "examinateur" | "salle") =>
    `${e.matiere} ${e.heure_debut.slice(0, 5)}–${e.heure_fin.slice(0, 5)}${(tailleCreneau.get(`${e.date}||${e.matiere}||${e.heure_debut}`) ?? 0) > 1 ? ` #${rangParallele.get(e.id)}` : ""}`
    + ` (${avec === "examinateur" ? nomsExaminateurs(e) : e.salle_intitule ?? "sans salle"})`;
  // Regroupe, jour par jour, les épreuves d'une même ressource dont les horaires se
  // recouvrent (A recouvre B, B recouvre C → un seul groupe A, B, C)
  function groupesSimultanes(ressources: (e: EpreuveFlat) => { id: number; nom: string }[]) {
    const parCle = new Map<string, { nom: string; eps: EpreuveFlat[] }>();
    for (const e of epreuves) {
      if (e.statut === "ANNULEE") continue; // comme la cloche : une épreuve annulée ne compte pas
      for (const r of ressources(e)) {
        const k = `${e.date}||${r.id}`;
        const entree = parCle.get(k) ?? { nom: r.nom, eps: [] };
        if (!entree.eps.some((x) => x.id === e.id)) entree.eps.push(e);
        parCle.set(k, entree);
      }
    }
    const res: { nom: string; eps: EpreuveFlat[] }[] = [];
    for (const { nom, eps } of parCle.values()) {
      const tries = [...eps].sort((a, b) => enMin(a.heure_debut) - enMin(b.heure_debut));
      let courant: EpreuveFlat[] = [];
      let fin = -1;
      for (const e of tries) {
        if (courant.length && enMin(e.heure_debut) < fin) {
          courant.push(e);
          fin = Math.max(fin, enMin(e.heure_fin));
        } else {
          if (courant.length > 1) res.push({ nom, eps: courant });
          courant = [e];
          fin = enMin(e.heure_fin);
        }
      }
      if (courant.length > 1) res.push({ nom, eps: courant });
    }
    return res;
  }
  const ajouterIncoherence = (type: string, nom: string, eps: EpreuveFlat[], texte: string, motif: string) => {
    const ids = eps.map((e) => e.id).sort((a, b) => a - b);
    const genre = type === "examinateur" ? "Examinateur" : type === "salle" ? "Salle" : "Surveillant";
    incoherences.push({ cle: `${type}-${nom}-${ids.join(",")}`, groupe: `${genre} ${nom}`, date: eps[0].date, heure: eps[0].heure_debut, texte, ids });
    for (const e of eps) motifsParEpreuve.set(e.id, [...(motifsParEpreuve.get(e.id) ?? []), motif]);
  };
  const dejaSignales = new Set<string>();
  for (const { nom, eps } of groupesSimultanes((e) => [
    ...(e.examinateur_id ? [{ id: e.examinateur_id, nom: `${e.examinateur_nom ?? ""} ${e.examinateur_prenom ?? ""}`.trim() }] : []),
    ...(e.examinateur2_id ? [{ id: e.examinateur2_id, nom: `${e.examinateur2_nom ?? ""} ${e.examinateur2_prenom ?? ""}`.trim() }] : []),
  ])) {
    const salleCommune = eps.every((e) => e.salle_id != null && e.salle_id === eps[0].salle_id) ? eps[0].salle_intitule : null;
    if (salleCommune) dejaSignales.add(eps.map((e) => e.id).sort((a, b) => a - b).join(","));
    ajouterIncoherence(
      "examinateur", nom, eps,
      `Examinateur ${nom} sur ${eps.length} épreuves en même temps${salleCommune ? `, dans la même salle ${salleCommune}` : ""} : ${eps.map((e) => decrire(e, "salle")).join(" ; ")}`,
      `Examinateur ${nom} sur plusieurs épreuves en même temps`,
    );
  }
  for (const { nom, eps } of groupesSimultanes((e) => (e.salle_id ? [{ id: e.salle_id, nom: e.salle_intitule ?? "?" }] : []))) {
    // Même examinateur, même salle, même moment : déjà signalé ci-dessus
    if (dejaSignales.has(eps.map((e) => e.id).sort((a, b) => a - b).join(","))) continue;
    ajouterIncoherence(
      "salle", nom, eps,
      `Salle ${nom} occupée par ${eps.length} épreuves en même temps : ${eps.map((e) => decrire(e, "examinateur")).join(" ; ")}`,
      `Salle ${nom} occupée par plusieurs épreuves en même temps`,
    );
  }
  for (const { nom, eps } of groupesSimultanes((e) => [
    ...(e.surveillant_id ? [{ id: e.surveillant_id, nom: `${e.surveillant_nom ?? ""} ${e.surveillant_prenom ?? ""}`.trim() }] : []),
    ...(e.surveillant2_id ? [{ id: e.surveillant2_id, nom: `${e.surveillant2_nom ?? ""} ${e.surveillant2_prenom ?? ""}`.trim() }] : []),
  ])) {
    ajouterIncoherence(
      "surveillant", nom, eps,
      `Surveillant ${nom} sur ${eps.length} épreuves qui se chevauchent : ${eps.map((e) => decrire(e, "salle")).join(" ; ")}`,
      `Surveillant ${nom} sur plusieurs épreuves qui se chevauchent`,
    );
  }
  incoherences.sort((a, b) => a.date.localeCompare(b.date) || a.heure.localeCompare(b.heure));
  // Par ressource, la plus touchée en premier
  const groupesIncoherences = [...incoherences.reduce((m, i) => m.set(i.groupe, [...(m.get(i.groupe) ?? []), i]), new Map<string, Incoherence[]>())]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], "fr"));
  const nbSecondaires = [filterTriplet, filterHeureDe || filterHeureA, filterSalle, filterSurvSalle, filterAVerifier].filter(Boolean).length;
  const voirSecondaires = plusDeFiltres || nbSecondaires > 0;

  // Affiche le créneau concerné : filtres réduits à sa journée et son heure
  function voirIncoherence(i: Incoherence) {
    setFilterMatiere("");
    setFilterTriplet("");
    setFilterSalle("");
    setFilterSurvSalle("");
    setFilterAVerifier(false);
    setFilterDateDu(i.date); setFilterDateAu(i.date);
    setFilterHeureDe(i.heure); setFilterHeureA(i.heure);
  }

  // Barre d'affectation groupée : épreuves visées et ce qui est pris autour d'elles
  const ciblesBulk = selected.size > 0
    ? epreuves.filter((e) => selected.has(`${e.date}||${e.matiere}||${e.heure_debut}`) && estDansRang(e))
    : [];
  const occBulk = occupations(ciblesBulk);
  const chevauchementBulk = ciblesSeChevauchent(ciblesBulk);

  const matieres = Array.from(new Set(epreuves.map((e) => e.matiere))).sort();
  // Salles par défaut : nombre de jurys parallèles de chaque matière (le plus grand créneau
  // dédoublé du planning), et une ligne par jury — plus celles déjà enregistrées au-delà
  const nbJurys = new Map<string, number>();
  for (const e of epreuves) {
    const n = rangParallele.get(e.id) ?? 1;
    if (n > (nbJurys.get(e.matiere) ?? 0)) nbJurys.set(e.matiere, n);
  }
  const lignesDefauts = matieres.flatMap((m) => {
    const nb = Math.max(nbJurys.get(m) ?? 1, ...defaults.filter((d) => d.matiere === m).map((d) => d.jury ?? 1));
    return Array.from({ length: nb }, (_, i) => ({ m, jury: i + 1, nb }));
  });
  const heures = Array.from(new Set(epreuves.map((e) => e.heure_debut))).sort();
  const joursPlanning = Array.from(new Set(epreuves.map((e) => e.date))).sort();
  const libJour = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" });
  const triplets = Array.from(new Set(epreuves.flatMap((e) => (e.triplet ? [e.triplet] : []))))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const filtered = epreuves
    .filter((e) => !filterTriplet || (filterTriplet === "__sans" ? !e.triplet : e.triplet === filterTriplet))
    .filter((e) => !filterMatiere || e.matiere === filterMatiere)
    .filter((e) => (!filterDateDu || e.date >= filterDateDu) && (!filterDateAu || e.date <= filterDateAu))
    .filter((e) => (!filterHeureDe || e.heure_debut >= filterHeureDe) && (!filterHeureA || e.heure_debut <= filterHeureA))
    .filter((e) => {
      if (!filterSalle) return true;
      if (filterSalle === "none") return e.salle_id == null;
      return e.salle_id === Number(filterSalle);
    })
    .filter((e) => {
      if (!filterSurvSalle) return true;
      if (filterSurvSalle === "none") return e.surveillant_id == null && e.surveillant2_id == null;
      return e.surveillant_id === Number(filterSurvSalle) || e.surveillant2_id === Number(filterSurvSalle);
    });

  // Grouper par (date, matière, heure) — granularité à l'heure plutôt qu'à la demi-journée :
  // deux créneaux de la même matière le même jour peuvent recevoir des salles différentes.
  // Si salles_par_matiere > 1, plusieurs épreuves partagent la même (date, matière, heure) —
  // g.epreuves peut alors avoir plus d'une entrée pour ce même créneau (salles dupliquées).
  type GroupKey = { date: string; matiere: string; heure_debut: string };
  const groupMap = filtered.reduce<Record<string, EpreuveFlat[]>>((acc, e) => {
    const k = `${e.date}||${e.matiere}||${e.heure_debut}`;
    (acc[k] ??= []).push(e);
    return acc;
  }, {});
  const groups: (GroupKey & { epreuves: EpreuveFlat[] })[] = Object.entries(groupMap)
    .map(([k, eps]) => {
      const [date, matiere, heure_debut] = k.split("||");
      return { date, matiere, heure_debut, epreuves: eps };
    })
    // Tri par heure d'abord (puis matière) — pour naviguer créneau par créneau,
    // toutes matières confondues, plutôt que de devoir parcourir toute une matière
    // avant d'atteindre la suivante à la même heure.
    .sort((a, b) => a.date.localeCompare(b.date) || a.heure_debut.localeCompare(b.heure_debut) || a.matiere.localeCompare(b.matiere));

  // "À vérifier" : doublon (plusieurs épreuves en parallèle sur ce créneau) pas encore
  // explicitement validé par l'admin. Ne se résout JAMAIS tout seul en choisissant une
  // salle dans la liste déroulante — seul le bouton "Valider" (qui coche salle_verifiee)
  // fait disparaître le groupe du filtre ; changer à nouveau la salle après coup annule la
  // validation (voir patch_epreuve côté backend).
  const estAVerifier = (g: { epreuves: EpreuveFlat[] }) => {
    if (g.epreuves.length < 2) return false;
    return !g.epreuves.every((e) => e.salle_verifiee);
  };
  const groupsAffiches = filterAVerifier ? groups.filter(estAVerifier) : groups;

  const dates = Array.from(new Set(groupsAffiches.map((g) => g.date))).sort();

  const activeSalles = salles.filter((s) => s.active);

  // Réinitialisation : vide les champs cochés sur tout le planning ou sur les créneaux
  // affichés (filtres), en une requête, et vide si demandé le tableau des salles par défaut
  const epreuvesAffichees = groupsAffiches.flatMap((g) => g.epreuves);
  // « Tout sélectionner » de la fourchette de dates : tous les créneaux affichés
  const clesAffichees = groupsAffiches.map((g) => `${g.date}||${g.matiere}||${g.heure_debut}`);
  const toutAfficheSelectionne = clesAffichees.length > 0 && clesAffichees.every((k) => selected.has(k));
  function basculerToutAffiche(coche: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      clesAffichees.forEach((k) => (coche ? next.add(k) : next.delete(k)));
      return next;
    });
  }
  const ciblesReinit = reinitPortee === "tout" ? epreuves : epreuvesAffichees;
  const champsReinit = (Object.keys(reinitChamps) as (keyof typeof reinitChamps)[]).filter((c) => reinitChamps[c]);
  async function reinitialiser() {
    if (!planningId) return;
    setReinitEnCours(true);
    try {
      if (champsReinit.length > 0 && ciblesReinit.length > 0) {
        await post(`plannings/${planningId}/epreuves/affecter-groupe`, {
          epreuve_ids: ciblesReinit.map((e) => e.id),
          ...Object.fromEntries(champsReinit.map((c) => [c, null])),
        });
      }
      if (reinitDefauts) await put(`plannings/${planningId}/salle-defaults`, []);
      const [eps, defs] = await Promise.all([
        get<EpreuveFlat[]>(`plannings/${planningId}/epreuves`),
        get<SalleDefaut[]>(`plannings/${planningId}/salle-defaults`),
      ]);
      setEpreuves(eps);
      setDefaults(defs);
      setDefautsEnregistres(defs);
      setSelected(new Set());
      setShowReinit(false);
      toast.success(`Réinitialisation faite${champsReinit.length ? ` sur ${ciblesReinit.length} épreuve(s)` : ""}${reinitDefauts ? ", salles par défaut vidées" : ""}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erreur");
    } finally {
      setReinitEnCours(false);
    }
  }

  // Vide le tableau des salles par défaut (sans toucher aux épreuves déjà affectées)
  const [videDefautsEnCours, setVideDefautsEnCours] = useState(false);
  async function viderDefauts() {
    if (!planningId) return;
    if (!await confirm(
      "Vider le tableau des salles par défaut ? Les salles et surveillants déjà affectés aux épreuves sont gardés ; seules les valeurs par défaut (utilisées pour les journées générées et les créneaux ajoutés) sont effacées.",
      { confirmLabel: "Réinitialiser", danger: true },
    )) return;
    setVideDefautsEnCours(true);
    try {
      await put(`plannings/${planningId}/salle-defaults`, []);
      setDefaults([]);
      setDefautsEnregistres([]);
      toast.success("Salles par défaut réinitialisées");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erreur");
    } finally {
      setVideDefautsEnCours(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="h-9 w-9 rounded-xl grid place-items-center text-white" style={{ backgroundColor: RED }}>
          <Building2 className="h-5 w-5" />
        </div>
        <div>
          <h2 className="text-xl font-bold text-gray-900">Salles &amp; surveillants</h2>
          <p className="text-xs text-gray-700">Affectez une salle d'examen et une salle de préparation à chaque créneau</p>
        </div>
      </div>

      <div className="space-y-5">
        {/* Panneau salles */}
        <div className="w-full bg-white rounded-2xl border border-black/5 shadow-sm p-4 space-y-3">
          <p className="text-xs font-semibold text-gray-700 uppercase tracking-wide">Salles disponibles</p>

          {/* Ajouter une salle */}
          <div className="flex gap-1.5 max-w-sm">
            <input aria-label="Nom de la nouvelle salle"
              type="text"
              value={newSalle}
              onChange={(e) => setNewSalle(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && createSalle()}
              placeholder="ex : 2042"
              className="flex-1 border rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-black/15"
            />
            <button
              onClick={createSalle}
              disabled={addingS || !newSalle.trim()}
              className="px-2.5 py-1.5 rounded-lg text-white text-sm font-medium disabled:opacity-40"
              style={{ backgroundColor: RED }}
            >
              {addingS ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            </button>
          </div>
          {addErr && <p className="text-xs text-red-500">{addErr}</p>}

          {/* Liste */}
          <div className="grid gap-2 grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8">
            {salles.length === 0 && (
              <p className="col-span-full text-sm text-gray-800 py-2">Aucune salle</p>
            )}
            {salles.map((s) => (
              <div key={s.id} className="group flex items-center gap-2 px-3 py-2 bg-white rounded-xl border border-black/10 hover:bg-black/[0.02]">
                <button
                  role="checkbox"
                  aria-checked={s.active}
                  aria-label={`Salle ${s.intitule} utilisable`}
                  onClick={() => toggleSalle(s)}
                  title={s.active ? "Salle utilisable — cliquer pour la désactiver" : "Salle désactivée — cliquer pour l'activer"}
                  className={`h-4 w-4 rounded border grid place-items-center flex-shrink-0 transition-colors ${s.active ? "bg-emerald-600 border-emerald-600" : "border-gray-500 bg-white"}`}
                >
                  {s.active && <Check className="h-3 w-3 text-white" strokeWidth={3} />}
                </button>
                <span className={`flex-1 text-sm font-mono ${s.active ? "text-gray-900" : "text-gray-700 line-through"}`}>
                  {s.intitule}
                </span>
                <button
                  onClick={() => deleteSalle(s.id)}
                  aria-label={`Supprimer la salle ${s.intitule}`}
                  title="Supprimer la salle"
                  className="p-1 rounded text-red-600 hover:bg-red-50 transition-opacity [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-gray-700">
            {activeSalles.length} salle(s) utilisable(s) sur {salles.length} · Case cochée = salle proposée dans les listes ; décochez pour la retirer sans la supprimer
          </p>
        </div>

        {/* Panneau épreuves */}
        <div
          className="w-full min-w-0 space-y-4"
          style={{ "--h-filtres": `${hFiltres}px`, "--decal-thead": `${hFiltres + 40}px` } as React.CSSProperties}
        >

          {/* Salles par défaut */}
          {planningId !== "" && (
            <div className="bg-white rounded-2xl border border-black/5 shadow-sm p-4 space-y-3">
              <button
                type="button"
                onClick={() => setDefautsOuverts((o) => !o)}
                aria-expanded={defautsOuverts}
                className="w-full flex items-center gap-2 text-left"
              >
                <ChevronRight className={`h-4 w-4 shrink-0 text-gray-800 transition ${defautsOuverts ? "rotate-90" : ""}`} aria-hidden />
                <span className="text-xs font-semibold text-gray-800 uppercase tracking-wide">Salles par défaut (facultatif)</span>
                <span className="text-xs text-gray-800">
                  {(() => {
                    const n = defautsEnregistres.filter((d) => d.salle_id != null || d.salle_preparation_id != null || d.surveillant_id != null || d.surveillant2_id != null).length;
                    return n ? `· ${n} ligne${n > 1 ? "s" : ""} renseignée${n > 1 ? "s" : ""}` : "· pour remplir le planning d'un coup";
                  })()}
                </span>
              </button>
              {defautsOuverts && (<>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs text-gray-800">
                    Une salle et un surveillant par matière (et par jury si elle est dédoublée), puis « Appliquer aux épreuves vides ».
                  </p>
                  <details className="mt-1 text-xs text-gray-800">
                    <summary className="cursor-pointer w-fit font-medium text-gray-900 hover:underline">En savoir plus</summary>
                    <ul className="mt-1 ml-4 list-disc space-y-0.5">
                      <li>Journées dédoublées : chaque jury (#1, #2…) a sa ligne. Un jury laissé vide n&apos;est pas rempli, il ne reprend pas les salles du jury #1. Les journées simples n&apos;utilisent que le jury #1.</li>
                      <li>« Appliquer » ne remplit que les épreuves à venir encore vides : un changement fait à la main (salle changée à la dernière minute) est gardé. Cochez « Remplacer aussi les affectations existantes » pour changer une salle sur toute la session.</li>
                      <li>Les épreuves passées ne sont jamais modifiées.</li>
                      <li>Ces valeurs remplissent aussi les journées générées et les créneaux ajoutés.</li>
                      <li>Remettre « — Aucune — » retire la valeur des épreuves qui l&apos;ont encore ; les affectations faites à la main sont gardées.</li>
                      <li>Pour ne toucher que certains créneaux, utilisez la sélection plus bas.</li>
                    </ul>
                  </details>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-xs text-gray-900 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={remplacerAffectees}
                    onChange={(e) => setRemplacerAffectees(e.target.checked)}
                    className="accent-[#C62828]"
                  />
                  Remplacer aussi les affectations existantes
                </label>
                <button
                  onClick={applyDefaults}
                  disabled={savingDefaults || (
                    !defaults.some((d) => d.salle_id != null || d.salle_preparation_id != null || d.surveillant_id != null || d.surveillant2_id != null)
                    && !defautsEnregistres.some((d) => d.salle_id != null || d.salle_preparation_id != null || d.surveillant_id != null || d.surveillant2_id != null)
                  )}
                  title="Choisissez d'abord au moins une salle ou un surveillant dans le tableau"
                  className="text-xs px-3 py-1.5 rounded-lg text-white font-medium hover:opacity-90 transition disabled:opacity-40 flex items-center gap-1.5" style={{ backgroundColor: RED }}>
                  {savingDefaults && <Loader2 className="h-3 w-3 animate-spin" />}
                  {remplacerAffectees ? "Appliquer à toutes les épreuves à venir" : "Appliquer aux épreuves vides"}
                </button>
                <button
                  type="button"
                  onClick={viderDefauts}
                  disabled={videDefautsEnCours || (
                    !defaults.some((d) => d.salle_id != null || d.salle_preparation_id != null || d.surveillant_id != null || d.surveillant2_id != null)
                    && !defautsEnregistres.some((d) => d.salle_id != null || d.salle_preparation_id != null || d.surveillant_id != null || d.surveillant2_id != null)
                  )}
                  title="Vider le tableau (les épreuves déjà affectées ne changent pas)"
                  className="text-xs px-3 py-1.5 rounded-lg border border-black/15 text-gray-900 font-medium hover:bg-black/[0.03] transition disabled:opacity-40 flex items-center gap-1.5"
                >
                  {videDefautsEnCours ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                  Réinitialiser
                </button>
                </div>
              </div>
              {matieres.length === 0 ? (
                <p className="text-xs text-gray-700">Aucune matière trouvée pour ce planning.</p>
              ) : (
                <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-black/5">
                      <th className="text-left py-1.5 text-gray-700 font-medium w-36">Matière</th>
                      <th className="text-left py-1.5 text-gray-800 font-semibold">Salle d'examen</th>
                      <th className="text-left py-1.5 text-gray-700 font-medium">Salle de préparation</th>
                      <th className="text-left py-1.5 text-gray-700 font-medium">Surveillant</th>
                      <th className="text-left py-1.5 text-gray-700 font-medium">Surveillant 2</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lignesDefauts.map(({ m, jury, nb }) => {
                      const d = defaults.find((x) => x.matiere === m && (x.jury ?? 1) === jury);
                      // Toutes les lignes sont simultanées (matières d'un triplet et jurys
                      // parallèles passent aux mêmes heures) : une salle d'examen ou un
                      // surveillant déjà pris sur une autre ligne est grisé, avec son usage.
                      const autres = lignesDefauts
                        .filter((l) => !(l.m === m && l.jury === jury))
                        .map((l) => ({
                          libelle: l.nb > 1 ? `${l.m} jury #${l.jury}` : l.m,
                          d: defaults.find((x) => x.matiere === l.m && (x.jury ?? 1) === l.jury),
                        }));
                      const salleExamPrise = (id: number) => {
                        const a = autres.find((o) => o.d?.salle_id === id);
                        if (a) return `salle d'examen de ${a.libelle}`;
                        const p = autres.find((o) => o.d?.salle_preparation_id === id);
                        return p ? `préparation de ${p.libelle}` : null;
                      };
                      // Une salle de préparation peut être partagée, mais pas servir d'examen ailleurs
                      const sallePrepPrise = (id: number) => {
                        const a = autres.find((o) => o.d?.salle_id === id);
                        return a ? `salle d'examen de ${a.libelle}` : null;
                      };
                      const survPris = (id: number, autreChamp: number | null | undefined) => {
                        if (id === autreChamp) return "déjà sur cette ligne";
                        const a = autres.find((o) => o.d?.surveillant_id === id || o.d?.surveillant2_id === id);
                        return a ? `déjà sur ${a.libelle}` : null;
                      };
                      const setD = (patch: Partial<SalleDefaut>) =>
                        setDefaults((prev) => {
                          const next = prev.filter((x) => !(x.matiere === m && (x.jury ?? 1) === jury));
                          return [...next, { matiere: m, jury, salle_id: d?.salle_id ?? null, salle_preparation_id: d?.salle_preparation_id ?? null, surveillant_id: d?.surveillant_id ?? null, surveillant2_id: d?.surveillant2_id ?? null, ...patch }];
                        });
                      return (
                        <tr key={`${m}#${jury}`} className={jury === nb ? "border-b border-black/[0.04] last:border-0" : ""}>
                          <td className="py-2 text-gray-900">
                            {jury === 1 && <span className="font-medium">{m}</span>}
                            {nb > 1 && <span className={`${jury === 1 ? "ml-1.5" : "pl-3"} text-gray-800`}>Jury #{jury}</span>}
                          </td>
                          <td className="py-2 pr-3">
                            <select
                              value={d?.salle_id ?? ""}
                              onChange={(e) => setD({ salle_id: e.target.value ? Number(e.target.value) : null })}
                              className="border rounded-lg px-2 py-1 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-black/15 w-36 max-w-full"
                            >
                              <option value="">— Aucune —</option>
                              {activeSalles.map((s) => {
                                const pris = s.id === d?.salle_preparation_id ? "déjà salle de préparation" : salleExamPrise(s.id);
                                return <option key={s.id} value={s.id} disabled={!!pris && s.id !== d?.salle_id}>{s.intitule}{pris ? ` — ${pris}` : ""}</option>;
                              })}
                            </select>
                          </td>
                          <td className="py-2 pr-3">
                            <select
                              value={d?.salle_preparation_id ?? ""}
                              onChange={(e) => setD({ salle_preparation_id: e.target.value ? Number(e.target.value) : null })}
                              className="border rounded-lg px-2 py-1 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-black/15 w-36 max-w-full"
                            >
                              <option value="">— Aucune —</option>
                              {activeSalles.map((s) => {
                                const pris = s.id === d?.salle_id ? "déjà salle d'examen" : sallePrepPrise(s.id);
                                return <option key={s.id} value={s.id} disabled={!!pris && s.id !== d?.salle_preparation_id}>{s.intitule}{pris ? ` — ${pris}` : ""}</option>;
                              })}
                            </select>
                          </td>
                          <td className="py-2 pr-3">
                            <select
                              value={d?.surveillant_id ?? ""}
                              onChange={(e) => setD({ surveillant_id: e.target.value ? Number(e.target.value) : null })}
                              className="border rounded-lg px-2 py-1 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-black/15 w-52 max-w-full"
                            >
                              <option value="">— Aucun —</option>
                              {surveillants.filter((s) => s.actif).map((s) => {
                                const pris = survPris(s.id, d?.surveillant2_id);
                                return <option key={s.id} value={s.id} disabled={!!pris && s.id !== d?.surveillant_id}>{s.nom} {s.prenom}{pris ? ` — ${pris}` : ""}</option>;
                              })}
                            </select>
                          </td>
                          <td className="py-2">
                            <select
                              value={d?.surveillant2_id ?? ""}
                              onChange={(e) => setD({ surveillant2_id: e.target.value ? Number(e.target.value) : null })}
                              className="border rounded-lg px-2 py-1 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-black/15 w-52 max-w-full"
                            >
                              <option value="">— Aucun —</option>
                              {surveillants.filter((s) => s.actif).map((s) => {
                                const pris = survPris(s.id, d?.surveillant_id);
                                return <option key={s.id} value={s.id} disabled={!!pris && s.id !== d?.surveillant2_id}>{s.nom} {s.prenom}{pris ? ` — ${pris}` : ""}</option>;
                              })}
                            </select>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
              )}
              {(() => {
                // Un même surveillant par défaut sur plusieurs matières se retrouve sur des
                // épreuves simultanées (les matières d'un triplet tournent aux mêmes heures)
                // (de même pour deux jurys parallèles d'une même matière)
                const parSurveillant = new Map<number, string[]>();
                for (const d of defaults) {
                  if (!matieres.includes(d.matiere)) continue;
                  const libelle = (nbJurys.get(d.matiere) ?? 1) > 1 || (d.jury ?? 1) > 1 ? `${d.matiere} jury #${d.jury ?? 1}` : d.matiere;
                  for (const id of new Set([d.surveillant_id, d.surveillant2_id])) {
                    if (id != null) parSurveillant.set(id, [...(parSurveillant.get(id) ?? []), libelle]);
                  }
                }
                const multiples = [...parSurveillant].filter(([, ms]) => ms.length > 1);
                if (multiples.length === 0) return null;
                return (
                  <div role="status" className="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-px" aria-hidden />
                    <div>
                      {multiples.map(([id, ms]) => {
                        const s = surveillants.find((x) => x.id === id);
                        return (
                          <p key={id}>
                            <strong>{s ? `${s.nom} ${s.prenom}` : "Ce surveillant"}</strong> est surveillant par défaut de {ms.length} lignes ({ms.join(", ")}).
                          </p>
                        );
                      })}
                      <p className="mt-0.5">
                        Ces épreuves ont lieu en même temps : appliqué tel quel, chaque surveillant se retrouvera sur
                        plusieurs salles à la fois. À garder seulement pour un surveillant d&apos;étage.
                      </p>
                    </div>
                  </div>
                );
              })()}
              </>)}
            </div>
          )}

          <Modal open={showReinit} onClose={() => setShowReinit(false)} title="Réinitialiser les affectations">
            <div className="space-y-4 text-sm text-gray-900">
              <div>
                <p className="font-semibold mb-1.5">À vider</p>
                {([
                  ["salle_id", "Salles d'examen"],
                  ["salle_preparation_id", "Salles de préparation"],
                  ["surveillant_id", "Surveillants"],
                  ["surveillant2_id", "Surveillants 2"],
                ] as const).map(([c, libelle]) => (
                  <label key={c} className="flex items-center gap-2 py-0.5 cursor-pointer">
                    <input type="checkbox" checked={reinitChamps[c]}
                      onChange={(e) => setReinitChamps((prev) => ({ ...prev, [c]: e.target.checked }))} />
                    {libelle}
                  </label>
                ))}
                <label className="flex items-center gap-2 py-0.5 cursor-pointer">
                  <input type="checkbox" checked={reinitDefauts} onChange={(e) => setReinitDefauts(e.target.checked)} />
                  Tableau « Salles par défaut par matière »
                </label>
              </div>
              <div>
                <p className="font-semibold mb-1.5">Sur quelles épreuves</p>
                <label className="flex items-center gap-2 py-0.5 cursor-pointer">
                  <input type="radio" checked={reinitPortee === "tout"} onChange={() => setReinitPortee("tout")} />
                  Tout le planning ({epreuves.length} épreuve{epreuves.length > 1 ? "s" : ""})
                </label>
                <label className="flex items-center gap-2 py-0.5 cursor-pointer">
                  <input type="radio" checked={reinitPortee === "affiches"} onChange={() => setReinitPortee("affiches")} />
                  Seulement les créneaux affichés avec les filtres actuels ({epreuvesAffichees.length} épreuve{epreuvesAffichees.length > 1 ? "s" : ""})
                </label>
              </div>
              <p className="text-xs text-gray-800 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2">
                Les inscriptions des candidats ne sont pas touchées. Les créneaux libres sans salle ou sans
                surveillant ne sont plus visibles des candidats tant qu&apos;ils ne sont pas réaffectés.
              </p>
              <div className="flex justify-end gap-2">
                <Btn label="Annuler" variant="ghost" small onClick={() => setShowReinit(false)} />
                <Btn
                  label={reinitEnCours ? "Réinitialisation…" : "Réinitialiser"}
                  icon={reinitEnCours ? Loader2 : RotateCcw}
                  variant="danger"
                  small
                  disabled={reinitEnCours || (!reinitDefauts && (champsReinit.length === 0 || ciblesReinit.length === 0))}
                  onClick={reinitialiser}
                />
              </div>
            </div>
          </Modal>

          {/* Filtres et barre de sélection groupée : figés en haut à la descente */}
          <div ref={barreFigeeRef} className="sticky top-0 z-30 bg-[#F5F5F5] -mx-1 px-1 py-2 -mt-2 space-y-3">
          {/* Sélection planning + filtre matière */}
          <div className="bg-white rounded-2xl border border-black/5 shadow-sm p-4 flex gap-3 flex-wrap">
            <div className="flex-1 min-w-[180px]">
              <label className="text-xs text-gray-700 mb-1 block">Planning</label>
              <select
                value={planningId}
                onChange={(e) => setPlanningId(e.target.value ? Number(e.target.value) : "")}
                className="w-full border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-black/15"
              >
                <option value="">— Choisir un planning —</option>
                {plannings.map((p) => (
                  <option key={p.id} value={p.id}>{p.nom}</option>
                ))}
              </select>
            </div>
            {voirSecondaires && (triplets.length > 0 || filterTriplet) && (
              <div className="flex-1 min-w-[120px]">
                <label className="text-xs text-gray-700 mb-1 block">Filtrer par triplet</label>
                <select
                  value={filterTriplet}
                  onChange={(e) => setFilterTriplet(e.target.value)}
                  className="w-full border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-black/15"
                >
                  <option value="">Tous</option>
                  {triplets.map((tr) => <option key={tr} value={tr}>{tr}</option>)}
                  {(epreuves.some((e) => !e.triplet) || filterTriplet === "__sans") && <option value="__sans">Sans triplet</option>}
                </select>
              </div>
            )}
            {matieres.length > 0 && (
              <div className="flex-1 min-w-[140px]">
                <label className="text-xs text-gray-700 mb-1 block">Filtrer par matière</label>
                <select
                  value={filterMatiere}
                  onChange={(e) => setFilterMatiere(e.target.value)}
                  className="w-full border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-black/15"
                >
                  <option value="">Toutes</option>
                  {matieres.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
            )}
            {joursPlanning.length > 0 && (
              <div className="min-w-[260px]">
                <label className="text-xs text-gray-700 mb-1 block flex items-center gap-2">
                  Fourchette de dates
                  {(filterDateDu || filterDateAu) && (
                    <button type="button" onClick={() => { setFilterDateDu(""); setFilterDateAu(""); }} className="text-gray-700 underline hover:text-black">effacer</button>
                  )}
                </label>
                <div className="flex items-center gap-1.5">
                  <select value={filterDateDu} onChange={(e) => { const v = e.target.value; setFilterDateDu(v); if (v && filterDateAu && filterDateAu < v) setFilterDateAu(v); }} className="flex-1 border rounded-lg px-2 py-2 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-black/15" title="Premier jour inclus">
                    <option value="">Du début</option>
                    {joursPlanning.map((d) => <option key={d} value={d}>{libJour(d)}</option>)}
                  </select>
                  <span className="text-xs text-gray-700">au</span>
                  <select value={filterDateAu} onChange={(e) => { const v = e.target.value; setFilterDateAu(v); if (v && filterDateDu && filterDateDu > v) setFilterDateDu(v); }} className="flex-1 border rounded-lg px-2 py-2 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-black/15" title="Dernier jour inclus">
                    <option value="">à la fin</option>
                    {joursPlanning.map((d) => <option key={d} value={d} disabled={!!filterDateDu && d < filterDateDu}>{libJour(d)}</option>)}
                  </select>
                </div>
                {(filterDateDu || filterDateAu) && clesAffichees.length > 0 && (
                  <label className="mt-1.5 flex items-center gap-1.5 text-xs text-gray-800 cursor-pointer w-fit" title="Coche tous les créneaux affichés (fourchette et autres filtres appliqués) pour l'affectation groupée">
                    <input type="checkbox" checked={toutAfficheSelectionne} onChange={(e) => basculerToutAffiche(e.target.checked)} className="cursor-pointer" />
                    Tout sélectionner ({clesAffichees.length} créneau{clesAffichees.length > 1 ? "x" : ""})
                  </label>
                )}
              </div>
            )}
            {voirSecondaires && heures.length > 0 && (
              <div className="min-w-[220px]">
                <label className="text-xs text-gray-700 mb-1 block flex items-center gap-2">
                  Fenêtre horaire (début du créneau)
                  {(filterHeureDe || filterHeureA) && (
                    <button type="button" onClick={() => { setFilterHeureDe(""); setFilterHeureA(""); }} className="text-gray-700 underline hover:text-black">effacer</button>
                  )}
                </label>
                <div className="flex items-center gap-1.5">
                  <select value={filterHeureDe} onChange={(e) => { const v = e.target.value; setFilterHeureDe(v); if (v && filterHeureA && filterHeureA < v) setFilterHeureA(v); }} className="flex-1 border rounded-lg px-2 py-2 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-black/15" title="Heure de début minimale (incluse)">
                    <option value="">De —</option>
                    {heures.map((h) => <option key={h} value={h}>{h.slice(0, 5)}</option>)}
                  </select>
                  <span className="text-xs text-gray-700">à</span>
                  <select value={filterHeureA} onChange={(e) => { const v = e.target.value; setFilterHeureA(v); if (v && filterHeureDe && filterHeureDe > v) setFilterHeureDe(v); }} className="flex-1 border rounded-lg px-2 py-2 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-black/15" title="Heure de début maximale (incluse)">
                    <option value="">à —</option>
                    {heures.map((h) => <option key={h} value={h} disabled={!!filterHeureDe && h < filterHeureDe}>{h.slice(0, 5)}</option>)}
                  </select>
                </div>
              </div>
            )}
            {voirSecondaires && epreuves.length > 0 && (
              <div className="flex-1 min-w-[160px]">
                <label className="text-xs text-gray-700 mb-1 block">Filtrer par salle d&apos;examen</label>
                <select
                  value={filterSalle}
                  onChange={(e) => setFilterSalle(e.target.value)}
                  className="w-full border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-black/15"
                >
                  <option value="">Toutes</option>
                  <option value="none">Non affectée</option>
                  {activeSalles.map((s) => (
                    <option key={s.id} value={s.id}>{s.intitule}</option>
                  ))}
                </select>
              </div>
            )}
            {voirSecondaires && epreuves.length > 0 && (
              <div className="flex-1 min-w-[160px]">
                <label className="text-xs text-gray-700 mb-1 block">Filtrer par surveillant</label>
                <select
                  value={filterSurvSalle}
                  onChange={(e) => setFilterSurvSalle(e.target.value)}
                  className="w-full border rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-1 focus:ring-black/15"
                >
                  <option value="">Tous</option>
                  <option value="none">Sans surveillant</option>
                  {surveillants.map((s) => (
                    <option key={s.id} value={s.id}>{s.nom} {s.prenom}{s.actif ? "" : " (inactif)"}</option>
                  ))}
                </select>
              </div>
            )}
            {voirSecondaires && epreuves.length > 0 && (
              <div>
                <span className="text-xs text-gray-700 mb-1 block">Contrôle</span>
                <label
                  className="flex items-center gap-1.5 text-sm text-gray-800 px-3 py-2 rounded-lg border bg-white cursor-pointer whitespace-nowrap hover:bg-black/[0.02] transition-colors"
                  title="Doublons (plusieurs salles en parallèle sur le même créneau) dont les salles ne sont pas toutes distinctes — non affectées ou affectées à la même salle physique, donc à risque de conflit"
                >
                  <input type="checkbox" checked={filterAVerifier} onChange={(e) => setFilterAVerifier(e.target.checked)} className="cursor-pointer" />
                  Doublons à vérifier
                </label>
              </div>
            )}
            {epreuves.length > 0 && (
              <div className="flex items-end pb-2">
                {nbSecondaires > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setFilterTriplet(""); setFilterHeureDe(""); setFilterHeureA("");
                      setFilterSalle(""); setFilterSurvSalle(""); setFilterAVerifier(false);
                      setPlusDeFiltres(false);
                    }}
                    className="text-xs font-medium text-gray-900 underline underline-offset-2 hover:text-black whitespace-nowrap"
                  >
                    Effacer {nbSecondaires > 1 ? `ces ${nbSecondaires} filtres` : "ce filtre"}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setPlusDeFiltres((v) => !v)}
                    aria-expanded={plusDeFiltres}
                    className="flex items-center gap-1 text-xs font-medium text-gray-900 hover:underline whitespace-nowrap"
                  >
                    <ChevronRight className={`h-3.5 w-3.5 transition-transform duration-150 ${plusDeFiltres ? "rotate-90" : ""}`} aria-hidden />
                    {plusDeFiltres ? "Moins de filtres" : "Plus de filtres (horaire, salle, surveillant…)"}
                  </button>
                )}
              </div>
            )}
            {planningId !== "" && (
              <div className="flex items-end pb-0.5 ml-auto">
                <Btn label="Réinitialiser…" icon={RotateCcw} variant="ghost" onClick={() => setShowReinit(true)} />
              </div>
            )}
          </div>

          {/* Barre de sélection groupée */}
          {selected.size > 0 && (
            <div className="bg-white rounded-2xl border border-black/5 shadow-sm px-4 py-3 flex items-center gap-3 flex-wrap">
              <span className="text-xs font-semibold text-gray-800">{selected.size} créneau(x) sélectionné(s)</span>
              {maxRangSelection > 1 && (
                <select
                  value={bulkRang}
                  onChange={(e) => setBulkRang(e.target.value)}
                  title="Salles parallèles concernées par l'affectation"
                  className="border rounded-lg px-2 py-1.5 text-xs bg-white text-gray-900 focus:outline-none focus:ring-1 focus:ring-black/15"
                >
                  <option value="">Toutes les salles parallèles</option>
                  {Array.from({ length: maxRangSelection }, (_, i) => String(i + 1)).map((r) => (
                    <option key={r} value={r}>Salle #{r} uniquement</option>
                  ))}
                  <option value="par">{Array.from({ length: maxRangSelection }, (_, i) => `#${i + 1}`).join(", ")} en une fois</option>
                </select>
              )}
              {bulkRang === "par" && maxRangSelection > 1 && (
                <div className="basis-full order-last space-y-2">
                  {Array.from({ length: maxRangSelection }, (_, i) => i + 1).map((r) => {
                    const c = choixDuRang(r);
                    const cibles = ciblesBulk.filter((e) => rangParallele.get(e.id) === r);
                    const occR = occupations(cibles);
                    // Salle d'examen : déjà prise ailleurs, choisie en préparation de ce rang,
                    // ou choisie comme salle d'examen d'une autre salle parallèle (même heure)
                    let prisesExamen = avecAutreRole(occR.salles, idBulk(c.prep), "déjà salle de préparation");
                    for (let k = 1; k <= maxRangSelection; k++) {
                      if (k !== r) prisesExamen = avecAutreRole(prisesExamen, idBulk(choixDuRang(k).salle), `choisie pour #${k}`);
                    }
                    return (
                      <div key={r} className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold text-gray-900 w-16">Salle #{r}</span>
                        <select value={c.salle} onChange={(e) => setChoixRang(r, { salle: e.target.value })} className="border rounded-lg px-2 py-1.5 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-black/15">
                          <option value="">— Salle d&apos;examen —</option>
                          <option value="null">Aucune</option>
                          {optionsOccupees(activeSalles, nomSalle, prisesExamen, null, ciblesSeChevauchent(cibles))}
                        </select>
                        <select value={c.prep} onChange={(e) => setChoixRang(r, { prep: e.target.value })} className="border rounded-lg px-2 py-1.5 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-black/15">
                          <option value="">— Salle de préparation —</option>
                          <option value="null">Aucune</option>
                          {optionsOccupees(activeSalles, nomSalle, avecAutreRole(occR.prepas, idBulk(c.salle), "déjà salle d'examen"), null)}
                        </select>
                        <select value={c.surv} onChange={(e) => setChoixRang(r, { surv: e.target.value })} className="border rounded-lg px-2 py-1.5 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-black/15">
                          <option value="">— Surveillant —</option>
                          <option value="null">Aucun</option>
                          {optionsOccupees(surveillants.filter((s) => s.actif), nomSurv, occR.survs, null, false, false)}
                        </select>
                        <select value={c.surv2} onChange={(e) => setChoixRang(r, { surv2: e.target.value })} className="border rounded-lg px-2 py-1.5 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-black/15">
                          <option value="">— Surveillant 2 —</option>
                          <option value="null">Aucun</option>
                          {optionsOccupees(surveillants.filter((s) => s.actif && String(s.id) !== c.surv), nomSurv, occR.survs, null, false, false)}
                        </select>
                      </div>
                    );
                  })}
                </div>
              )}
              {bulkRang !== "par" && (<>
              <select
                value={bulkSalleId}
                onChange={(e) => setBulkSalleId(e.target.value)}
                className="border rounded-lg px-2 py-1.5 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-black/15"
              >
                <option value="">— Salle d'examen —</option>
                <option value="null">Aucune</option>
                {optionsOccupees(activeSalles, nomSalle, avecAutreRole(occBulk.salles, idBulk(bulkSallePrepId), "déjà salle de préparation"), null, chevauchementBulk)}
              </select>
              <select
                value={bulkSallePrepId}
                onChange={(e) => setBulkSallePrepId(e.target.value)}
                className="border rounded-lg px-2 py-1.5 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-black/15"
              >
                <option value="">— Salle de préparation —</option>
                <option value="null">Aucune</option>
                {optionsOccupees(activeSalles, nomSalle, avecAutreRole(occBulk.prepas, idBulk(bulkSalleId), "déjà salle d'examen"), null)}
              </select>
              <select
                value={bulkSurvId}
                onChange={(e) => setBulkSurvId(e.target.value)}
                className="border rounded-lg px-2 py-1.5 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-black/15"
              >
                <option value="">— Surveillant —</option>
                <option value="null">Aucun</option>
                {optionsOccupees(surveillants.filter((s) => s.actif), nomSurv, occBulk.survs, null, false, false)}
              </select>
              <select
                value={bulkSurv2Id}
                onChange={(e) => setBulkSurv2Id(e.target.value)}
                className="border rounded-lg px-2 py-1.5 text-xs bg-white focus:outline-none focus:ring-1 focus:ring-black/15"
              >
                <option value="">— Surveillant 2 —</option>
                <option value="null">Aucun</option>
                {optionsOccupees(
                  surveillants.filter((s) => s.actif && String(s.id) !== bulkSurvId), nomSurv, occBulk.survs, null, false, false,
                )}
              </select>
              </>)}
              <button
                onClick={applyBulkSelection}
                disabled={saving === -1 || (bulkRang === "par"
                  ? Array.from({ length: maxRangSelection }, (_, i) => i + 1).every((r) => choixVide(choixDuRang(r)))
                  : bulkSalleId === "" && bulkSallePrepId === "" && bulkSurvId === "" && bulkSurv2Id === "")}
                className="px-3 py-1.5 rounded-lg text-xs text-white font-medium disabled:opacity-40 transition"
                style={{ backgroundColor: RED }}
              >
                Appliquer
              </button>
              <button onClick={() => { setSelected(new Set()); setBulkRang(""); setChoixParRang({}); }} className="text-xs text-gray-700 hover:text-black transition ml-auto">
                Annuler
              </button>
              {chevauchementBulk && bulkRang !== "par" && (
                <p className="basis-full text-xs text-amber-900">
                  Les créneaux sélectionnés ont lieu en même temps : une même salle d&apos;examen ne peut pas leur être donnée à tous (salles grisées).
                  Les surveillants restent possibles (surveillant d&apos;étage), mais le chevauchement sera signalé en alerte.
                  {maxRangSelection > 1 ? " Pour les salles, choisissez « #1, #2… en une fois » (une salle par jury), « Salle #N uniquement » ou réduisez la sélection." : " Pour les salles, réduisez la sélection."}
                </p>
              )}
            </div>
          )}

          </div>

          {/* Alerte : incohérences sur tout le planning */}
          {planningId !== "" && !loading && incoherences.length > 0 && (
            <div className="rounded-2xl border border-red-300 bg-red-50 px-4 py-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-red-700 shrink-0" />
                <p className="text-sm font-semibold text-red-900">
                  {incoherences.length} incohérence{incoherences.length > 1 ? "s" : ""} sur ce planning
                </p>
                {groupesIncoherences.length > 5 && (
                  <button onClick={() => setToutesIncoherences((v) => !v)} className="ml-auto text-xs font-medium text-red-900 underline">
                    {toutesIncoherences ? "Réduire" : `Tout afficher (${groupesIncoherences.length} groupes)`}
                  </button>
                )}
              </div>
              {/* Regroupées par ressource (surveillant, examinateur, salle) : 108 lignes du même
                  type deviennent « Surveillant X — 40 », dont on déplie le détail */}
              <ul className="mt-2 divide-y divide-red-200/70">
                {(toutesIncoherences ? groupesIncoherences : groupesIncoherences.slice(0, 5)).map(([groupe, liste]) => (
                  <li key={groupe} className="py-1.5">
                    <button
                      onClick={() => setGroupeOuvert((g) => (g === groupe ? null : groupe))}
                      aria-expanded={groupeOuvert === groupe}
                      className="w-full flex items-center gap-2 text-left text-xs text-red-950 rounded hover:bg-red-100/60 px-1 py-0.5 transition-colors"
                    >
                      <ChevronRight className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${groupeOuvert === groupe ? "rotate-90" : ""}`} />
                      <span className="font-semibold">{groupe}</span>
                      <span className="text-red-900">— {liste.length} incohérence{liste.length > 1 ? "s" : ""}</span>
                    </button>
                    {groupeOuvert === groupe && (
                      <ul className="mt-1 ml-5 space-y-1 max-h-64 overflow-y-auto pr-1">
                        {liste.map((i) => (
                          <li key={i.cle} className="flex items-start gap-2 text-xs text-red-950">
                            <span className="font-semibold whitespace-nowrap">
                              {new Date(i.date + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short" })}
                            </span>
                            <span className="flex-1">{i.texte}</span>
                            <button
                              onClick={() => voirIncoherence(i)}
                              className="shrink-0 px-2 py-0.5 rounded border border-red-300 bg-white text-red-900 font-medium hover:bg-red-100 transition-colors"
                              title="Afficher ce créneau dans le tableau"
                            >
                              Voir
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Modifications ponctuelles */}
          {planningId !== "" && dates.length > 0 && (
            <div className="flex items-center gap-2 pt-1">
              <p className="text-xs font-semibold text-gray-700 uppercase tracking-wide">Modifications ponctuelles</p>
              <div className="flex-1 h-px bg-black/[0.06]" />
            </div>
          )}

          {/* Tableau */}
          {loading ? (
            <div className="flex items-center justify-center py-20">
              <Loader2 className="h-6 w-6 animate-spin text-gray-700" />
            </div>
          ) : !planningId ? (
            <div className="bg-white rounded-2xl border border-black/5 shadow-sm p-12 text-center">
              <Building2 className="h-10 w-10 mx-auto mb-3 text-gray-700" />
              <p className="text-sm text-gray-700">Sélectionnez un planning pour affecter les salles</p>
            </div>
          ) : dates.length === 0 ? (
            <div className="bg-white rounded-2xl border border-black/5 shadow-sm p-12 text-center">
              <p className="text-sm text-gray-700">
                {filterAVerifier ? "Aucun doublon à vérifier — toutes les salles en parallèle sont bien distinctes." : "Aucun créneau trouvé pour ce planning."}
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {dates.map((date) => {
                const dayGroups = groupsAffiches.filter((g) => g.date === date);
                return (
                  <div key={date} className="bg-white rounded-2xl border border-black/5 shadow-sm overflow-clip">
                    <div className="sticky top-[var(--h-filtres,0px)] z-20 h-10 px-4 flex items-center bg-[#FAFAFA] shadow-[0_1px_0_rgba(0,0,0,0.06)]">
                      <span className="text-xs font-semibold text-gray-800">
                        {new Date(date + "T12:00:00").toLocaleDateString("fr-FR", {
                          weekday: "long", day: "numeric", month: "long",
                        })}
                      </span>
                    </div>
                    <SyncedScrollX>
                    <table className="w-full text-xs min-w-[820px]">
                      <thead className="[&_th]:shadow-[inset_0_-1px_0_rgba(0,0,0,0.08)]">
                        <tr>
                          <th className="sticky top-[var(--decal-thead,0px)] z-20 bg-white h-9 px-4 py-2 w-8">
                            <input
                              type="checkbox"
                              checked={dayGroups.every((g) => selected.has(`${g.date}||${g.matiere}||${g.heure_debut}`))}
                              onChange={(e) => {
                                setSelected((prev) => {
                                  const next = new Set(prev);
                                  dayGroups.forEach((g) => {
                                    const k = `${g.date}||${g.matiere}||${g.heure_debut}`;
                                    e.target.checked ? next.add(k) : next.delete(k);
                                  });
                                  return next;
                                });
                              }}
                              className="cursor-pointer"
                            />
                          </th>
                          <th className="sticky top-[var(--decal-thead,0px)] z-20 bg-white h-9 text-left px-4 py-2 text-gray-700 font-medium w-20" title="Triplet de la matrice de la journée type">Triplet</th>
                          <th className="sticky top-[var(--decal-thead,0px)] z-20 bg-white h-9 text-left px-4 py-2 text-gray-700 font-medium w-36">Matière</th>
                          <th className="sticky top-[var(--decal-thead,0px)] z-20 bg-white h-9 text-left px-4 py-2 text-gray-700 font-medium w-40">Horaire (prépa → oral)</th>
                          <th className="sticky top-[var(--decal-thead,0px)] z-20 bg-white h-9 text-left px-4 py-2 text-gray-700 font-medium w-20">Salles</th>
                          <th className="sticky top-[var(--decal-thead,0px)] z-20 bg-white h-9 text-left px-4 py-2 text-gray-800 font-semibold">Salle d'examen</th>
                          <th className="sticky top-[var(--decal-thead,0px)] z-20 bg-white h-9 text-left px-4 py-2 text-gray-700 font-medium">Salle de préparation</th>
                          <th className="sticky top-[var(--decal-thead,0px)] z-20 bg-white h-9 text-left px-4 py-2 text-gray-700 font-medium">Surveillant</th>
                          <th className="sticky top-[var(--decal-thead,0px)] z-20 bg-white h-9 text-left px-4 py-2 text-gray-700 font-medium">Surveillant 2</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Array.from(new Set(dayGroups.map((g) => g.heure_debut))).sort().flatMap((h, hIdx) => {
                        const heureGroups = dayGroups.filter((g) => g.heure_debut === h);
                        return [
                          <tr key={`h-${h}`} className={hIdx > 0 ? "border-t-2 border-black/10" : undefined}>
                            <td colSpan={9} className="px-4 py-1.5 bg-[#f6f6f6] text-[11px] font-bold text-gray-800 tracking-wide sticky top-9 z-10">
                              {h.slice(0, 5)} <span className="font-normal text-gray-700">— {heureGroups.reduce((n, g) => n + g.epreuves.length, 0)} créneau(x)</span>
                            </td>
                          </tr>,
                          ...heureGroups.flatMap((g) => {
                          const key = `${g.date}||${g.matiere}||${g.heure_debut}`;
                          const isSelected = selected.has(key);
                          // salles_par_matiere / dédoublement sélectif > 1 : plusieurs épreuves
                          // parallèles partagent ce même créneau (même matière, même heure) —
                          // chacune doit pouvoir recevoir SA PROPRE salle (jury 1 → salle 203,
                          // jury 2 → salle 204, etc.), pas la même pour toutes.
                          const hasDoublons = g.epreuves.length > 1;
                          // Heure de préparation = heure_debut - preparation_minutes (même
                          // formule que la vue Candidats), "—" si pas de prépa configurée.
                          const prepMin = g.epreuves[0]?.preparation_minutes ?? null;
                          const heurePrepa = prepMin
                            ? (() => {
                                const [h, m] = g.heure_debut.slice(0, 5).split(":").map(Number);
                                const total = h * 60 + m - prepMin;
                                return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
                              })()
                            : "—";
                          const rowSpan = g.epreuves.length;

                          return g.epreuves.map((ep, epIdx) => {
                            const occ = occupations([ep]);
                            const conflit = (prises: Map<number, string>, v: number | null) => v != null && prises.has(v);
                            const bordure = (en: boolean) => (en ? "border-amber-500 bg-amber-50" : "bg-white");
                            return (
                            <tr key={ep.id} className={`border-b border-black/[0.04] last:border-0 ${motifsParEpreuve.has(ep.id) ? "bg-red-50" : isSelected ? "bg-amber-50/60" : "hover:bg-black/[0.01]"}`}>
                              {epIdx === 0 && (
                                <>
                                  <td className="px-4 py-2.5 align-top" rowSpan={rowSpan}>
                                    <input
                                      type="checkbox"
                                      checked={isSelected}
                                      onChange={(e) => {
                                        setSelected((prev) => {
                                          const next = new Set(prev);
                                          e.target.checked ? next.add(key) : next.delete(key);
                                          return next;
                                        });
                                      }}
                                      title={hasDoublons ? "Sélectionne les 2 salles parallèles pour une affectation groupée" : undefined}
                                      className="cursor-pointer"
                                    />
                                  </td>
                                  {/* Triplet de la case. Des blocs parallèles (Jury #1, #2…) portent
                                      chacun leur propre numéro : on les affiche tous, avec leur rang,
                                      sinon seul celui du #1 apparaissait et la suite semblait sauter. */}
                                  <td className="px-4 py-2.5 align-top" rowSpan={rowSpan}>
                                    {(() => {
                                      const distincts = Array.from(new Set(g.epreuves.flatMap((e) => (e.triplet ? [e.triplet] : []))));
                                      if (distincts.length === 0) return <span className="text-gray-700" title="Journée sans numéro de triplet">—</span>;
                                      if (distincts.length === 1) return <span className="text-xs font-bold px-2 py-0.5 rounded bg-gray-100 text-gray-900 tabular-nums">{distincts[0]}</span>;
                                      return (
                                        <div className="flex flex-col gap-1">
                                          {g.epreuves.map((e) => (
                                            <span key={e.id} className="whitespace-nowrap">
                                              <span className="text-[11px] text-gray-700 font-mono mr-1">#{rangParallele.get(e.id)}</span>
                                              <span className="text-xs font-bold px-2 py-0.5 rounded bg-gray-100 text-gray-900 tabular-nums">{e.triplet ?? "—"}</span>
                                            </span>
                                          ))}
                                        </div>
                                      );
                                    })()}
                                  </td>
                                  <td className="px-4 py-2.5 align-top font-medium text-gray-900" rowSpan={rowSpan}>{g.matiere}</td>
                                  <td className="px-4 py-2.5 align-top font-mono text-xs whitespace-nowrap" rowSpan={rowSpan}>
                                    <span className="text-gray-700">{heurePrepa}</span>
                                    <span className="text-gray-700 mx-1">→</span>
                                    <span className="text-gray-900 font-semibold">{g.heure_debut?.slice(0, 5)}</span>
                                    <span className="text-gray-700 mx-1">→</span>
                                    <span className="text-gray-800">{ep.heure_fin?.slice(0, 5) ?? "—"}</span>
                                  </td>
                                  <td className="px-4 py-2.5 align-top text-gray-700" rowSpan={rowSpan} title={hasDoublons ? "Plusieurs salles en parallèle pour ce créneau — une salle par ligne ci-dessous" : ""}>
                                    <div className="flex items-center gap-1.5">
                                      <span>{g.epreuves.length}</span>
                                      {hasDoublons && (
                                        g.epreuves.every((e) => e.salle_verifiee) ? (
                                          <span className="text-emerald-600" title="Doublon validé">
                                            <CheckCircle2 className="h-3.5 w-3.5" />
                                          </span>
                                        ) : (
                                          <button
                                            onClick={() => validerGroupe(g.epreuves.map((e) => e.id))}
                                            disabled={saving === -1}
                                            title="Confirmer que les salles de ce doublon ont bien été vérifiées"
                                            className="text-[11px] px-1.5 py-0.5 rounded border border-amber-300 text-amber-700 bg-amber-50 hover:bg-amber-100 transition font-medium disabled:opacity-50"
                                          >
                                            Valider
                                          </button>
                                        )
                                      )}
                                    </div>
                                  </td>
                                </>
                              )}
                              <td className="px-4 py-2.5 whitespace-nowrap">
                                {motifsParEpreuve.has(ep.id) && (
                                  <span title={motifsParEpreuve.get(ep.id)!.join("\n")} className="inline-flex align-middle mr-1.5 cursor-help">
                                    <AlertTriangle className="h-3.5 w-3.5 text-red-700" />
                                  </span>
                                )}
                                {(tailleCreneau.get(key) ?? 0) > 1 && (
                                  <span className="text-[11px] text-gray-700 font-mono mr-1.5 align-middle">#{rangParallele.get(ep.id)}</span>
                                )}
                                <select
                                  value={ep.salle_id ?? ""}
                                  onChange={(ev) => assignSalleSingle(ep.id, "salle_id", ev.target.value ? Number(ev.target.value) : null)}
                                  disabled={saving === -1}
                                  title={conflit(occ.salles, ep.salle_id) ? `Salle déjà utilisée sur ce créneau (${occ.salles.get(ep.salle_id!)})` : undefined}
                                  className={`border rounded-lg px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-black/15 w-36 max-w-full ${bordure(conflit(occ.salles, ep.salle_id))}`}
                                >
                                  <option value="">— Aucune —</option>
                                  {optionsOccupees(activeSalles, nomSalle, avecAutreRole(occ.salles, ep.salle_preparation_id, "salle de préparation de ce créneau"), ep.salle_id)}
                                </select>
                              </td>
                              <td className="px-4 py-2.5">
                                <select
                                  value={ep.salle_preparation_id ?? ""}
                                  onChange={(ev) => assignSalleSingle(ep.id, "salle_preparation_id", ev.target.value ? Number(ev.target.value) : null)}
                                  disabled={saving === -1}
                                  title={conflit(occ.prepas, ep.salle_preparation_id) ? `Salle utilisée pour un examen pendant la préparation (${occ.prepas.get(ep.salle_preparation_id!)})` : undefined}
                                  className={`border rounded-lg px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-black/15 w-36 max-w-full ${bordure(conflit(occ.prepas, ep.salle_preparation_id))}`}
                                >
                                  <option value="">— Aucune —</option>
                                  {optionsOccupees(activeSalles, nomSalle, avecAutreRole(occ.prepas, ep.salle_id, "salle d'examen de ce créneau"), ep.salle_preparation_id)}
                                </select>
                              </td>
                              <td className="px-4 py-2.5">
                                <select
                                  value={ep.surveillant_id ?? ""}
                                  onChange={(ev) => assignSalleSingle(ep.id, "surveillant_id", ev.target.value ? Number(ev.target.value) : null)}
                                  disabled={saving === -1}
                                  title={conflit(occ.survs, ep.surveillant_id) ? `Chevauchement : surveille aussi en même temps ${occ.survs.get(ep.surveillant_id!)}` : undefined}
                                  className={`border rounded-lg px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-black/15 w-52 max-w-full ${bordure(conflit(occ.survs, ep.surveillant_id))}`}
                                >
                                  <option value="">— Aucun —</option>
                                  {/* Le 2ᵉ surveillant de la même épreuve n'est pas proposé en 1er */}
                                  {optionsOccupees(surveillants.filter((s) => s.actif && s.id !== ep.surveillant2_id), nomSurv, occ.survs, ep.surveillant_id, false, false)}
                                </select>
                              </td>
                              <td className="px-4 py-2.5">
                                <select
                                  value={ep.surveillant2_id ?? ""}
                                  onChange={(ev) => assignSalleSingle(ep.id, "surveillant2_id", ev.target.value ? Number(ev.target.value) : null)}
                                  disabled={saving === -1}
                                  title={conflit(occ.survs, ep.surveillant2_id) ? `Chevauchement : surveille aussi en même temps ${occ.survs.get(ep.surveillant2_id!)}` : undefined}
                                  className={`border rounded-lg px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-black/15 w-52 max-w-full ${bordure(conflit(occ.survs, ep.surveillant2_id))}`}
                                >
                                  <option value="">— Aucun —</option>
                                  {optionsOccupees(surveillants.filter((s) => s.actif && s.id !== ep.surveillant_id), nomSurv, occ.survs, ep.surveillant2_id, false, false)}
                                </select>
                              </td>
                            </tr>
                            );
                          });
                          }),
                        ];
                        })}
                      </tbody>
                    </table>
                    </SyncedScrollX>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
