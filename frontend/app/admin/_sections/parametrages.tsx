"use client";

import React, { useState, useEffect, useCallback, useRef } from "react";
import { useToast, useConfirm } from "../Toast";
import {
  Plus,
  Trash2,
  RefreshCw,
  Download,
  Upload,
  UserPlus,
  Link2,
  CheckCircle2,
  Shield,
  Key,
  Bold,
  Italic,
  Underline,
  List,
  ListOrdered,
  Eraser,
  Eye,
  EyeOff,
} from "lucide-react";
import {
  Btn,
  ErrorMsg,
  EtablissementItem,
  Field,
  Input,
  RED,
  Spinner,
  del,
  get,
  patch,
  post,
  put,
  useFiltre,
  MenuLigne,
} from "./commun";
import { ReglesMotDePasse, motDePasseValide } from "../../_espace/securite";

type MessageType = {
  code: string;
  sujet: string;
  corps_html: string;
};

type AdminAccount = {
  id: number;
  username: string;
  actif: boolean;
  role: "admin" | "super_admin";
  email?: string | null;
};

// Champ mot de passe avec un œil pour afficher / masquer la saisie
function PasswordInput(props: Omit<React.InputHTMLAttributes<HTMLInputElement>, "type">) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <input
        autoComplete="new-password"
        {...props}
        type={visible ? "text" : "password"}
        className="w-full pl-3 pr-9 py-2 rounded-lg border border-black/10 text-sm focus:outline-none focus:ring-2 focus:ring-black/10 bg-white"
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        className="absolute inset-y-0 right-0 px-2.5 grid place-items-center text-gray-800 hover:text-black"
        title={visible ? "Masquer le mot de passe" : "Afficher le mot de passe"}
        aria-label={visible ? "Masquer le mot de passe" : "Afficher le mot de passe"}
      >
        {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

// ── Éditeur WYSIWYG (messages-type) ─────────────────────────────────────────────
// Bouton de la barre d'outils — composant à part (pas défini dans RichTextEditor) : un
// composant recréé à chaque rendu perdrait son identité React à chaque frappe.
function ToolbarBtn({
  command, arg, icon: Icon, title, onExec, className = "",
}: { command: string; arg?: string; icon: typeof Bold; title: string; onExec: (command: string, arg?: string) => void; className?: string }) {
  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()} // garde la sélection de texte active dans l'éditeur
      onClick={() => onExec(command, arg)}
      title={title}
      className={`p-1.5 rounded hover:bg-black/5 text-gray-800 hover:text-black transition ${className}`}
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  );
}

// Remplace l'édition du HTML brut par un contentEditable + barre d'outils classique
// (gras/italique/souligné/listes/lien) — l'admin voit le rendu mis en forme, pas les
// balises. `value` ne réinjecte le HTML dans le DOM que quand il change depuis
// L'EXTÉRIEUR (changement de message sélectionné) — jamais pendant la frappe, sinon le
// curseur sauterait à chaque caractère saisi.
function RichTextEditor({ value, onChange }: { value: string; onChange: (html: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const lastValue = useRef(value);

  useEffect(() => {
    if (ref.current && value !== lastValue.current) {
      ref.current.innerHTML = value;
      lastValue.current = value;
    }
  }, [value]);

  const emit = () => {
    if (!ref.current) return;
    const html = ref.current.innerHTML;
    lastValue.current = html;
    onChange(html);
  };

  const exec = (command: string, arg?: string) => {
    ref.current?.focus();
    document.execCommand(command, false, arg);
    emit();
  };

  // Insertion d'un lien : panneau intégré (au lieu de la fenêtre native du navigateur).
  // La sélection du texte est mémorisée à l'ouverture puis rétablie avant d'insérer.
  const [lien, setLien] = useState<string | null>(null);
  const selection = useRef<Range | null>(null);
  const ouvrirLien = () => {
    const sel = window.getSelection();
    selection.current = sel && sel.rangeCount && ref.current?.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    setLien("https://");
  };
  const insertLink = () => {
    const url = (lien ?? "").trim();
    setLien(null);
    if (!url || url === "https://") return;
    ref.current?.focus();
    if (selection.current) {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(selection.current);
    }
    exec("createLink", url);
  };

  return (
    <div className="rounded-lg border border-black/10 bg-white overflow-hidden focus-within:ring-2 focus-within:ring-black/10">
      <div className="flex items-center gap-0.5 px-2 py-1.5 border-b border-black/10 bg-gray-50">
        <ToolbarBtn command="bold" icon={Bold} title="Gras" onExec={exec} />
        <ToolbarBtn command="italic" icon={Italic} title="Italique" onExec={exec} />
        <ToolbarBtn command="underline" icon={Underline} title="Souligné" onExec={exec} />
        <div className="w-px h-4 bg-black/10 mx-1" />
        <ToolbarBtn command="insertUnorderedList" icon={List} title="Liste à puces" onExec={exec} />
        <ToolbarBtn command="insertOrderedList" icon={ListOrdered} title="Liste numérotée" onExec={exec} />
        <div className="w-px h-4 bg-black/10 mx-1" />
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={ouvrirLien}
          title="Insérer un lien"
          aria-label="Insérer un lien"
          className="p-1.5 rounded hover:bg-black/5 text-gray-800 hover:text-black transition"
        >
          <Link2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => exec("removeFormat")}
          title="Effacer la mise en forme"
          className="p-1.5 rounded hover:bg-black/5 text-gray-800 hover:text-black transition ml-auto"
        >
          <Eraser className="h-3.5 w-3.5" />
        </button>
      </div>
      {lien !== null && (
        <div className="flex items-center gap-2 px-2 py-1.5 border-b border-black/10 bg-white">
          <Link2 className="h-3.5 w-3.5 text-gray-700 shrink-0" />
          <input
            autoFocus
            type="url"
            value={lien}
            onChange={(e) => setLien(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); insertLink(); }
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setLien(null); }
            }}
            aria-label="Adresse du lien"
            placeholder="https://…"
            className="flex-1 min-w-0 text-sm px-2 py-1 rounded border border-black/15 focus:outline-none focus:ring-2 focus:ring-black/10"
          />
          <button type="button" onClick={insertLink}
            className="text-xs font-semibold px-2.5 py-1 rounded bg-black text-white hover:bg-black/80 transition-colors">
            Insérer
          </button>
          <button type="button" onClick={() => setLien(null)}
            className="text-xs px-2.5 py-1 rounded border border-black/10 hover:bg-black/5 transition-colors">
            Annuler
          </button>
        </div>
      )}
      <div
        ref={ref}
        contentEditable
        suppressContentEditableWarning
        onInput={emit}
        className="w-full min-h-[220px] max-h-[420px] overflow-y-auto px-3 py-2.5 text-sm leading-relaxed focus:outline-none [&_a]:text-blue-600 [&_a]:underline [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5"
      />
    </div>
  );
}

// ── ParametragesSection ────────────────────────────────────────────────────────
const MESSAGE_LABELS: Record<string, string> = {
  ADMISSIBILITE:     "Admissibilité (identifiants de connexion)",
  CONVOCATION:       "Convocation aux oraux",
  RAPPEL:            "Rappel (J-2 et J-1)",
  DESINSCRIPTION:    "Confirmation de désinscription",
  CHANGEMENT_CRENEAU: "Changement de créneau par le candidat",
  LISTE_ATTENTE:     "Enregistrement liste d'attente",
  PLACE_LIBEREE:     "Place libérée (liste d'attente, envoi manuel)",
  CHANGEMENT_CANDIDAT: "Changement de salle ou d'horaire (candidat)",
  CHANGEMENT_EXAMINATEUR: "Changement de salle ou d'horaire (examinateur)",
  PUBLICATION_NOTES: "Publication des notes",
  IDENTIFIANTS_INTERVENANT: "Identifiants surveillants et examinateurs",
  REINITIALISATION_MDP: "Mot de passe oublié (lien de réinitialisation)",
  CONSIGNES_ACCUEIL: "Consignes importantes (page d'accueil candidat)",
  CONTACTS_SURVEILLANT: "Contacts utiles (espace surveillant)",
  CONTACTS_CANDIDAT: "Contact (espace candidat)",
  CONTACTS_EXAMINATEUR: "Contact (espace examinateur)",
};

// Codes qui ne sont pas des emails (pas de "Sujet") — juste du contenu affiché tel quel
// sur une page du portail candidat ou de l'espace surveillant.
const MESSAGE_NON_EMAIL_CODES = new Set(["CONSIGNES_ACCUEIL", "CONTACTS_SURVEILLANT", "CONTACTS_CANDIDAT", "CONTACTS_EXAMINATEUR"]);

// Variables propres à un modèle (sinon : liste générique)
const MESSAGE_VARIABLES: Record<string, { vars: string[]; aide?: string }> = {
  IDENTIFIANTS_INTERVENANT: {
    vars: ["{prenom}", "{nom}", "{login}", "{password}", "{url}", "{role}"],
    aide: "Un seul modèle pour les surveillants et les examinateurs : {role} vaut « surveillant(e) » ou « examinateur·rice », {url} mène à l'espace correspondant.",
  },
  REINITIALISATION_MDP: { vars: ["{prenom}", "{nom}", "{login}", "{url}", "{minutes}"] },
  CHANGEMENT_CRENEAU: {
    vars: ["{prenom}", "{nom}", "{date}", "{ancienne_date}", "{epreuves}", "{url}"],
    aide: "Envoyé au candidat qui change lui-même de créneau, même si l'option « Envoyer les convocations aux candidats » est décochée : {date} = nouvelle date, {ancienne_date} = date quittée, {epreuves} = tableau des nouveaux créneaux.",
  },
  CHANGEMENT_CANDIDAT: {
    vars: ["{prenom}", "{nom}", "{date}", "{changements}", "{epreuves}", "{url}"],
    aide: "Envoyé automatiquement quand la salle ou l'horaire d'un créneau attribué change à moins de 2 jours de l'oral : {changements} = ce qui a changé, {epreuves} = tableau des créneaux à jour.",
  },
  CHANGEMENT_EXAMINATEUR: {
    vars: ["{prenom}", "{nom}", "{changements}", "{url}"],
    aide: "Envoyé automatiquement à l'examinateur des créneaux concernés : {changements} = liste des créneaux modifiés (matière, date, candidat, ce qui a changé).",
  },
};
const VARIABLES_GENERIQUES = ["{prenom}", "{nom}", "{login}", "{password}", "{date}", "{epreuves}", "{journees}", "{url}", "{jours}"];

// ── ReferentielSection : générique Matières / Salles ──────────────────────────
type ReferentielItem = { id: number; intitule: string; active: boolean; planche_requise?: boolean };

function ReferentielSection({
  entite,
  label,
  labelPlural,
}: {
  entite: "matieres" | "salles";
  label: string;
  labelPlural: string;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [items, setItems] = useState<ReferentielItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [newIntitule, setNewIntitule] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");

  // Matières : noms encore utilisés (épreuves, notes…) dont la fiche a été supprimée
  type Orpheline = { intitule: string; usages: string; suggestion_id: number | null };
  const [orphelines, setOrphelines] = useState<Orpheline[]>([]);
  const [choixOrphelines, setChoixOrphelines] = useState<Record<string, number | "">>({});
  const [rattachementEnCours, setRattachementEnCours] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setItems(await get<ReferentielItem[]>(`parametrages/${entite}/`));
      if (entite === "matieres") {
        // Chargé à part : en cas d'échec, l'encadré ne s'affiche simplement pas
        get<Orpheline[]>("parametrages/matieres/orphelines").then(setOrphelines).catch(() => setOrphelines([]));
      }
    } finally {
      setLoading(false);
    }
  }, [entite]);

  const rattacher = async (o: Orpheline) => {
    const versId = choixOrphelines[o.intitule] ?? o.suggestion_id ?? "";
    const cible = items.find((i) => i.id === versId);
    if (!cible) return;
    if (!await confirm(
      `Remplacer « ${o.intitule} » par « ${cible.intitule} » partout (${o.usages}) ?`,
      { confirmLabel: "Remplacer" },
    )) return;
    setRattachementEnCours(o.intitule);
    try {
      const res = await post<{ ancien: string; dans: string; renommes: string }>(
        "parametrages/matieres/orphelines/rattacher", { intitule: o.intitule, vers_id: cible.id },
      );
      toast.success(`« ${res.ancien} » remplacée par « ${res.dans} » (${res.renommes})`);
      load();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setRattachementEnCours("");
    }
  };

  useEffect(() => { load(); }, [load]);

  const handleCreate = async () => {
    if (!newIntitule.trim()) return;
    setCreating(true);
    setError("");
    try {
      await post(`parametrages/${entite}/`, { intitule: newIntitule.trim(), active: true });
      setNewIntitule("");
      toast.success(`${label} ajouté(e)`);
      load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setCreating(false);
    }
  };

  const toggleActive = async (item: ReferentielItem) => {
    try {
      const updated = await patch<ReferentielItem>(
        `parametrages/${entite}/${item.id}`,
        { active: !item.active }
      );
      setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  // Matières : planche exigée ou non pour ouvrir les créneaux aux candidats
  const togglePlanche = async (item: ReferentielItem) => {
    const requise = item.planche_requise === false;
    try {
      const updated = await patch<ReferentielItem>(`parametrages/${entite}/${item.id}`, { planche_requise: requise });
      setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
      toast.success(requise
        ? `« ${item.intitule} » : planche obligatoire pour ouvrir les créneaux`
        : `« ${item.intitule} » : créneaux ouverts aux candidats sans planche`);
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  const handleDelete = async (item: ReferentielItem) => {
    if (!await confirm(`Supprimer « ${item.intitule} » ?`, { confirmLabel: "Supprimer", danger: true })) return;
    try {
      await del(`parametrages/${entite}/${item.id}`);
      toast.success(`${label} supprimé(e)`);
      load();
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  // Matières : fusion d'un doublon (« Math » → « Maths ») — renomme partout puis supprime
  const [fusion, setFusion] = useState<{ item: ReferentielItem; versId: number | "" } | null>(null);
  const [fusionEnCours, setFusionEnCours] = useState(false);
  // Confirme puis fusionne `source` dans `cible` ; vrai si la fusion a eu lieu
  const fusionner = async (source: ReferentielItem, cible: ReferentielItem, intro = "") => {
    if (!await confirm(
      `${intro}Fusionner « ${source.intitule} » dans « ${cible.intitule} » ? Ses épreuves, notes, journées types, fiches examinateurs et salles par défaut passeront sur « ${cible.intitule} », puis « ${source.intitule} » sera supprimée.`,
      { confirmLabel: "Fusionner", danger: true },
    )) return false;
    setFusionEnCours(true);
    try {
      const res = await post<{ fusionnee: string; dans: string; renommes: string }>(
        `parametrages/matieres/${source.id}/fusionner`, { vers_id: cible.id },
      );
      toast.success(`« ${res.fusionnee} » fusionnée dans « ${res.dans} » (${res.renommes})`);
      load();
      return true;
    } catch (e: any) {
      toast.error(e.message);
      return false;
    } finally {
      setFusionEnCours(false);
    }
  };
  const handleFusion = async () => {
    if (!fusion || fusion.versId === "") return;
    const cible = items.find((i) => i.id === fusion.versId);
    if (cible && await fusionner(fusion.item, cible)) setFusion(null);
  };

  // Matières : renommage (recopié partout côté serveur). Si le nouveau nom est celui d'une
  // autre matière, à la casse, aux accents ou au « s » final près (« Math » → « Maths »),
  // c'est un doublon : on propose de fusionner dans celle-ci.
  const [renommage, setRenommage] = useState<{ item: ReferentielItem; valeur: string } | null>(null);
  const [renommageEnCours, setRenommageEnCours] = useState(false);
  const cleMatiere = (s: string) => {
    const c = s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, "");
    return c.length > 3 && c.endsWith("s") ? c.slice(0, -1) : c;
  };
  const handleRenommage = async () => {
    if (!renommage) return;
    const { item } = renommage;
    const valeur = renommage.valeur.split(/\s+/).filter(Boolean).join(" ");
    if (!valeur || valeur === item.intitule) { setRenommage(null); return; }
    const doublon = items.find((i) => i.id !== item.id && cleMatiere(i.intitule) === cleMatiere(valeur));
    if (doublon) {
      if (await fusionner(item, doublon, `« ${doublon.intitule} » existe déjà. `)) setRenommage(null);
      return;
    }
    setRenommageEnCours(true);
    try {
      const updated = await patch<ReferentielItem>(`parametrages/matieres/${item.id}`, { intitule: valeur });
      setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
      toast.success(`« ${item.intitule} » renommée en « ${updated.intitule} » partout`);
      setRenommage(null);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setRenommageEnCours(false);
    }
  };

  // Ligne de fusion ou de renommage en cours (matières actives et inactives)
  const ligneEdition = (item: ReferentielItem) => {
    if (fusion?.item.id === item.id) return (
      <div key={item.id} className="flex flex-wrap items-center gap-2 px-5 py-3 bg-amber-50/60">
        <span className="text-sm text-gray-900">
          Fusionner <strong>{item.intitule}</strong> dans
        </span>
        <select
          aria-label={`Matière qui remplace ${item.intitule}`}
          value={fusion.versId}
          onChange={(e) => setFusion({ item, versId: e.target.value ? Number(e.target.value) : "" })}
          className="rounded-lg border border-black/15 bg-white px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-black/10"
        >
          <option value="">— Choisir —</option>
          {items.filter((i) => i.id !== item.id).map((i) => (
            <option key={i.id} value={i.id}>{i.intitule}{i.active ? "" : " (inactive)"}</option>
          ))}
        </select>
        <Btn label={fusionEnCours ? "…" : "Fusionner"} small onClick={handleFusion} disabled={fusionEnCours || fusion.versId === ""} />
        <Btn label="Annuler" small variant="ghost" onClick={() => setFusion(null)} disabled={fusionEnCours} />
      </div>
    );
    if (renommage?.item.id === item.id) return (
      <div key={item.id} className="flex flex-wrap items-center gap-2 px-5 py-3 bg-gray-50">
        <input
          aria-label={`Nouveau nom de ${item.intitule}`}
          autoFocus
          value={renommage.valeur}
          onChange={(e) => setRenommage({ item, valeur: e.target.value })}
          onKeyDown={(e) => { if (e.key === "Enter") handleRenommage(); if (e.key === "Escape") setRenommage(null); }}
          className="flex-1 min-w-40 rounded-lg border border-black/15 bg-white px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-black/10"
        />
        <Btn label={renommageEnCours || fusionEnCours ? "…" : "Renommer"} small onClick={handleRenommage} disabled={renommageEnCours || fusionEnCours || !renommage.valeur.trim()} />
        <Btn label="Annuler" small variant="ghost" onClick={() => setRenommage(null)} disabled={renommageEnCours || fusionEnCours} />
      </div>
    );
    return null;
  };

  // Boutons Renommer / Fusionner d'une matière
  const boutonsMatiere = (item: ReferentielItem) => entite === "matieres" && (
    <>
      <button
        onClick={() => { setFusion(null); setRenommage({ item, valeur: item.intitule }); }}
        title="Changer le nom de la matière partout (épreuves, notes, journées types…)"
        className="text-xs text-gray-800 hover:text-black transition px-2 py-1 rounded border border-black/10 hover:border-black/30"
      >
        Renommer
      </button>
      {items.length > 1 && (
        <button
          onClick={() => { setRenommage(null); setFusion({ item, versId: "" }); }}
          title="Doublon (ex. « Math » / « Maths ») : tout passer sur une autre matière, puis supprimer celle-ci"
          className="text-xs text-gray-800 hover:text-black transition px-2 py-1 rounded border border-black/10 hover:border-black/30"
        >
          Fusionner…
        </button>
      )}
    </>
  );

  const actives = items.filter((i) => i.active);
  const inactives = items.filter((i) => !i.active);

  return (
    <div className="max-w-xl">
      <div className="bg-white rounded-2xl border border-black/5 shadow-sm overflow-hidden">
        {/* Formulaire d'ajout */}
        <div className="p-5 border-b border-black/5">
          <p className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-3">
            Nouvelle {label.toLowerCase()}
          </p>
          <div className="flex gap-2">
            <input aria-label={`Intitulé de la ${label.toLowerCase()}…`}
              type="text"
              value={newIntitule}
              onChange={(e) => setNewIntitule(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleCreate()}
              placeholder={`Intitulé de la ${label.toLowerCase()}…`}
              className="flex-1 rounded-lg border border-black/15 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-black/10"
            />
            <Btn
              label={creating ? "…" : "Ajouter"}
              icon={Plus}
              onClick={handleCreate}
              disabled={creating || !newIntitule.trim()}
              small
            />
          </div>
          {error && <p className="text-xs text-red-500 mt-2">{error}</p>}
          {entite === "matieres" && (
            <p className="text-xs text-gray-800 mt-3">
              <strong>Planche obligatoire</strong> : un créneau de la matière n&apos;est ouvert aux candidats
              qu&apos;avec une planche (sujet) assignée, en plus de la salle, de l&apos;examinateur et du
              surveillant. Décochez-la pour les matières sans planche.
            </p>
          )}
        </div>

        {/* Noms orphelins : matière supprimée mais nom encore utilisé */}
        {entite === "matieres" && orphelines.length > 0 && (
          <div role="status" className="px-5 py-4 border-b border-amber-200 bg-amber-50 text-sm text-amber-950 space-y-3">
            <p>
              <strong>Matière{orphelines.length > 1 ? "s" : ""} supprimée{orphelines.length > 1 ? "s" : ""} mais encore utilisée{orphelines.length > 1 ? "s" : ""}</strong>
              {" "}: remplacez {orphelines.length > 1 ? "ces noms" : "ce nom"} par une matière de la liste.
            </p>
            {orphelines.map((o) => (
              <div key={o.intitule} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0">
                  <strong>« {o.intitule} »</strong> <span className="text-amber-900">({o.usages})</span> →
                </span>
                <select
                  aria-label={`Matière qui remplace ${o.intitule}`}
                  value={choixOrphelines[o.intitule] ?? o.suggestion_id ?? ""}
                  onChange={(e) => setChoixOrphelines((c) => ({ ...c, [o.intitule]: e.target.value ? Number(e.target.value) : "" }))}
                  className="rounded-lg border border-black/15 bg-white px-2 py-1 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-black/10"
                >
                  <option value="">— Choisir —</option>
                  {items.map((i) => (
                    <option key={i.id} value={i.id}>{i.intitule}{i.active ? "" : " (inactive)"}</option>
                  ))}
                </select>
                <Btn
                  label={rattachementEnCours === o.intitule ? "…" : "Remplacer"}
                  small
                  onClick={() => rattacher(o)}
                  disabled={!!rattachementEnCours || (choixOrphelines[o.intitule] ?? o.suggestion_id ?? "") === ""}
                />
              </div>
            ))}
          </div>
        )}

        {/* Liste */}
        {loading ? (
          <div className="flex justify-center py-10"><Spinner /></div>
        ) : items.length === 0 ? (
          <div className="py-10 text-center text-sm text-gray-700">
            Aucune {labelPlural} enregistrée
          </div>
        ) : (
          <div className="divide-y divide-black/5">
            {actives.map((item) => ligneEdition(item) ?? (
              <div key={item.id} className="flex items-center gap-3 px-5 py-3">
                <span className="flex-1 text-sm font-medium text-gray-900">{item.intitule}</span>
                {entite === "matieres" && (
                  <label
                    className="inline-flex items-center gap-1.5 text-xs text-gray-900 cursor-pointer select-none"
                    title="Exiger une planche (sujet) pour ouvrir les créneaux de cette matière aux candidats"
                  >
                    <input
                      type="checkbox"
                      checked={item.planche_requise !== false}
                      onChange={() => togglePlanche(item)}
                      className="accent-[#C62828] cursor-pointer"
                    />
                    Planche obligatoire
                  </label>
                )}
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                  Actif
                </span>
                <button
                  onClick={() => toggleActive(item)}
                  className="text-xs text-gray-700 hover:text-amber-600 transition px-2 py-1 rounded border border-black/10 hover:border-amber-300"
                >
                  Désactiver
                </button>
                {boutonsMatiere(item)}
                <button
                  onClick={() => handleDelete(item)}
                  aria-label={`Supprimer ${item.intitule}`}
                  className="text-gray-700 hover:text-red-500 transition"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            {inactives.length > 0 && (
              <>
                <div className="px-5 py-2 bg-black/[0.02]">
                  <span className="text-[11px] font-semibold text-gray-700 uppercase tracking-wide">
                    Inactives ({inactives.length})
                  </span>
                </div>
                {inactives.map((item) => ligneEdition(item) ?? (
                  <div key={item.id} className="flex items-center gap-3 px-5 py-3">
                    <span className="flex-1 text-sm text-gray-700 line-through">{item.intitule}</span>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-gray-100 text-gray-700 border border-black/10 font-medium">
                      Inactif
                    </span>
                    <button
                      onClick={() => toggleActive(item)}
                      className="text-xs text-gray-700 hover:text-emerald-600 transition px-2 py-1 rounded border border-black/10 hover:border-emerald-300"
                    >
                      Activer
                    </button>
                    {boutonsMatiere(item)}
                    <button
                      onClick={() => handleDelete(item)}
                      className="text-gray-700 hover:text-red-500 transition"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function EtablissementsSection() {
  const toast = useToast();
  const confirm = useConfirm();
  const [etablissements, setEtablissements] = useState<EtablissementItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try { setEtablissements(await get<EtablissementItem[]>("parametrages/etablissements/")); }
    catch { /* ignore */ }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);

  const filtered = etablissements.filter((e) => {
    const q = search.toLowerCase();
    return e.nom.toLowerCase().includes(q) || e.code_uai.toLowerCase().includes(q) || (e.ville ?? "").toLowerCase().includes(q);
  });

  async function handleImport(file: File) {
    setImporting(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch("/api/backend/excel/etablissements/import", { method: "POST", body: fd, cache: "no-store" });
      const text = await r.text();
      let data: { created: number; updated: number; errors: string[] };
      try { data = JSON.parse(text); } catch { throw new Error(text || `Erreur ${r.status}`); }
      if (!r.ok) throw new Error((data as any).detail ?? `Erreur ${r.status}`);
      toast.success(`Import OK : ${data.created} créés, ${data.updated} mis à jour${data.errors.length ? ` — ${data.errors.length} erreur(s)` : ""}`);
      await load();
    } catch (e: unknown) { toast.error(e instanceof Error ? e.message : "Erreur import"); }
    finally { setImporting(false); if (fileRef.current) fileRef.current.value = ""; }
  }

  async function handleDelete(id: number, nom: string) {
    if (!await confirm(`Supprimer "${nom}" ?`, { confirmLabel: "Supprimer", danger: true })) return;
    try { await del(`parametrages/etablissements/${id}`); toast.success("Établissement supprimé"); await load(); }
    catch (e: unknown) { toast.error(e instanceof Error ? e.message : "Erreur"); }
  }

  return (
    <div className="max-w-3xl space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex gap-2">
          <a
            href="/api/backend/excel/etablissements/template"
            className="inline-flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg border border-black/10 hover:bg-black/5 transition"
          >
            <Download className="h-3.5 w-3.5" /> Modèle Excel
          </a>
          <button
            onClick={() => fileRef.current?.click()}
            disabled={importing}
            className="inline-flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg border border-blue-200 text-blue-600 hover:bg-blue-50 transition disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" /> {importing ? "Import…" : "Importer Excel"}
          </button>
          <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) handleImport(f); }} />
        </div>
        <input aria-label="Rechercher"
          className="border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-black/10 w-56"
          placeholder="Rechercher…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div className="bg-white rounded-2xl border border-black/5 shadow-sm overflow-hidden">
        <div className="px-4 py-2.5 border-b bg-gray-50 grid grid-cols-12 gap-2 text-xs font-semibold text-gray-700 uppercase tracking-wide">
          <span className="col-span-2">Code UAI</span>
          <span className="col-span-5">Établissement</span>
          <span className="col-span-2">Ville</span>
          <span className="col-span-2">Dép.</span>
          <span className="col-span-1" />
        </div>
        {loading ? (
          <div className="p-6 flex justify-center"><Spinner /></div>
        ) : filtered.length === 0 ? (
          <p className="p-6 text-sm text-gray-700 text-center">
            {etablissements.length === 0 ? "Aucun établissement. Importez un fichier Excel." : "Aucun résultat."}
          </p>
        ) : (
          <div className="divide-y max-h-[60vh] overflow-y-auto">
            {filtered.map((e) => (
              <div key={e.id} className="grid grid-cols-12 gap-2 px-4 py-2.5 text-sm items-center hover:bg-gray-50">
                <span className="col-span-2 font-mono text-xs text-gray-800">{e.code_uai}</span>
                <span className="col-span-5 font-medium">{e.nom}</span>
                <span className="col-span-2 text-gray-800 text-xs">{e.ville ?? "—"}</span>
                <span className="col-span-2 text-gray-800 text-xs">{e.departement ?? "—"}</span>
                <button
                  onClick={() => handleDelete(e.id, e.nom)}
                  className="col-span-1 text-gray-700 hover:text-red-500 transition flex justify-end"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      <p className="text-xs text-gray-700">{etablissements.length} établissement(s) enregistré(s)</p>
    </div>
  );
}

export function ParametragesSection() {
  const [tab, setTab] = useFiltre<"matieres" | "salles" | "etablissements" | "messages" | "mdp" | "comptes">("parametrages:onglet", "matieres");
  const toastAdmins = useToast();
  const confirmAdmins = useConfirm();
  const [adminAccounts, setAdminAccounts] = useState<AdminAccount[]>([]);
  const [loadingAdmins, setLoadingAdmins] = useState(true);
  const [newAdminUsername, setNewAdminUsername] = useState("");
  const [newAdminPassword, setNewAdminPassword] = useState("");
  const [newAdminEmail, setNewAdminEmail] = useState("");
  // Édition de l'adresse email d'un compte (nécessaire au « mot de passe oublié »)
  const [emailFor, setEmailFor] = useState<number | null>(null);
  const [emailValue, setEmailValue] = useState("");
  const [creatingAdmin, setCreatingAdmin] = useState(false);
  const [adminErr, setAdminErr] = useState("");
  const [resetPwFor, setResetPwFor] = useState<number | null>(null);
  const [resetPwValue, setResetPwValue] = useState("");
  const [newAdminSuperAdmin, setNewAdminSuperAdmin] = useState(false);
  const [myRole, setMyRole] = useState<"admin" | "super_admin" | null>(null);
  const [monIdentifiant, setMonIdentifiant] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageType[]>([]);
  const [selected, setSelected] = useState<MessageType | null>(null);
  const [sujet, setSujet] = useState("");
  const [corps, setCorps] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveOk, setSaveOk] = useState(false);
  const [loadingMsg, setLoadingMsg] = useState(true);

  // Reset mdp
  const [candidatEmail, setCandidatEmail] = useState("");
  const [resetResult, setResetResult] = useState<{ login: string; new_password: string } | null>(null);
  const [resetting, setResetting] = useState(false);
  const [resetErr, setResetErr] = useState("");

  const loadMessages = useCallback(async () => {
    setLoadingMsg(true);
    try {
      const data = await get<MessageType[]>("parametrages/message-types/");
      setMessages(data);
      if (data.length > 0 && !selected) {
        setSelected(data[0]);
        setSujet(data[0].sujet);
        setCorps(data[0].corps_html);
      }
    } catch { /* ignore */ }
    finally { setLoadingMsg(false); }
  }, [selected]);

  useEffect(() => { loadMessages(); }, [loadMessages]);

  const selectMessage = (mt: MessageType) => {
    setSelected(mt);
    setSujet(mt.sujet);
    setCorps(mt.corps_html);
    setSaveOk(false);
  };

  const saveMessage = async () => {
    if (!selected) return;
    setSaving(true);
    setSaveOk(false);
    try {
      const updated = await put<MessageType>(
        `parametrages/message-types/${selected.code}`,
        { sujet, corps_html: corps }
      );
      setMessages((prev) => prev.map((m) => m.code === updated.code ? updated : m));
      setSelected(updated);
      setSaveOk(true);
    } catch { /* ignore */ }
    finally { setSaving(false); }
  };

  const doResetPassword = async () => {
    if (!candidatEmail.trim()) return;
    setResetting(true);
    setResetErr("");
    setResetResult(null);
    try {
      const res = await post<{ login: string; new_password: string }>(
        `parametrages/candidats/reset-password-by-email`,
        { email: candidatEmail.trim() }
      );
      setResetResult(res);
    } catch (e: unknown) {
      setResetErr(e instanceof Error ? e.message : "Erreur");
    } finally {
      setResetting(false);
    }
  };

  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        setMyRole(data?.role === "super_admin" ? "super_admin" : "admin");
        setMonIdentifiant(typeof data?.username === "string" ? data.username : null);
      })
      .catch(() => setMyRole("admin"));
  }, []);

  const isSuperAdmin = myRole === "super_admin";

  const loadAdmins = useCallback(async () => {
    setLoadingAdmins(true);
    try {
      const data = await get<AdminAccount[]>("comptes/");
      setAdminAccounts(data);
    } catch { /* ignore */ }
    finally { setLoadingAdmins(false); }
  }, []);

  useEffect(() => { if (tab === "comptes" && isSuperAdmin) loadAdmins(); }, [tab, isSuperAdmin, loadAdmins]);

  const createAdmin = async () => {
    if (!newAdminUsername.trim() || !motDePasseValide(newAdminPassword)) return;
    setCreatingAdmin(true);
    setAdminErr("");
    try {
      await post<AdminAccount>("comptes/", {
        username: newAdminUsername.trim(),
        password: newAdminPassword,
        role: newAdminSuperAdmin ? "super_admin" : "admin",
        email: newAdminEmail.trim() || null,
      });
      setNewAdminUsername("");
      setNewAdminPassword("");
      setNewAdminEmail("");
      setNewAdminSuperAdmin(false);
      toastAdmins.success("Compte admin créé");
      loadAdmins();
    } catch (e: unknown) {
      setAdminErr(e instanceof Error ? e.message : "Erreur");
    } finally {
      setCreatingAdmin(false);
    }
  };

  const toggleAdminActif = async (a: AdminAccount) => {
    if (a.actif && !await confirmAdmins(
      `Désactiver le compte « ${a.username} » ? Il ne pourra plus se connecter tant qu'il n'est pas réactivé.`,
      { confirmLabel: "Désactiver", danger: true },
    )) return;
    try {
      await patch<AdminAccount>(`comptes/${a.id}`, { actif: !a.actif });
      loadAdmins();
    } catch (e: unknown) {
      toastAdmins.error(e instanceof Error ? e.message : "Erreur");
    }
  };

  const toggleAdminRole = async (a: AdminAccount) => {
    const versSuper = a.role !== "super_admin";
    if (!await confirmAdmins(
      versSuper
        ? `Promouvoir « ${a.username} » super-admin ? Il aura accès à la gestion des comptes et au Monitoring.`
        : `Retirer les droits super-admin de « ${a.username} » ?`,
      { confirmLabel: versSuper ? "Promouvoir" : "Retirer les droits", danger: !versSuper },
    )) return;
    try {
      await patch<AdminAccount>(`comptes/${a.id}`, { role: a.role === "super_admin" ? "admin" : "super_admin" });
      loadAdmins();
    } catch (e: unknown) {
      toastAdmins.error(e instanceof Error ? e.message : "Erreur");
    }
  };

  const submitResetPassword = async (a: AdminAccount) => {
    if (resetPwValue.length < 8) return;
    try {
      await patch<AdminAccount>(`comptes/${a.id}`, { password: resetPwValue });
      toastAdmins.success("Mot de passe réinitialisé");
      setResetPwFor(null);
      setResetPwValue("");
    } catch (e: unknown) {
      toastAdmins.error(e instanceof Error ? e.message : "Erreur");
    }
  };

  const submitEmail = async (a: AdminAccount) => {
    const v = emailValue.trim();
    if (v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) {
      toastAdmins.error("Adresse email invalide");
      return;
    }
    try {
      await patch<AdminAccount>(`comptes/${a.id}`, { email: v });
      toastAdmins.success(v ? "Adresse email enregistrée" : "Adresse email retirée");
      setEmailFor(null);
      setEmailValue("");
      loadAdmins();
    } catch (e: unknown) {
      toastAdmins.error(e instanceof Error ? e.message : "Erreur");
    }
  };

  const deleteAdmin = async (a: AdminAccount) => {
    if (!await confirmAdmins(`Supprimer le compte « ${a.username} » ?`, { confirmLabel: "Supprimer", danger: true })) return;
    try {
      await del(`comptes/${a.id}`);
      toastAdmins.success("Compte supprimé");
      loadAdmins();
    } catch (e: unknown) {
      toastAdmins.error(e instanceof Error ? e.message : "Erreur");
    }
  };

  const tabs = [
    { key: "matieres" as const, label: "Matières" },
    { key: "salles" as const, label: "Salles" },
    { key: "etablissements" as const, label: "Établissements" },
    { key: "messages" as const, label: "Messages-type" },
    { key: "mdp" as const, label: "Mots de passe" },
    ...(isSuperAdmin ? [{ key: "comptes" as const, label: "Administrateur" }] : []),
  ];

  // Si un compte non super-admin se retrouve sur l'onglet (ex. via un ancien lien), on le renvoie ailleurs.
  useEffect(() => {
    if (tab === "comptes" && myRole !== null && !isSuperAdmin) setTab("matieres");
  }, [tab, myRole, isSuperAdmin, setTab]);

  const doExportParametrages = () => {
    const a = document.createElement("a");
    a.href = "/api/backend/excel/parametrages/export";
    a.download = "parametrages.xlsx";
    a.click();
  };

  return (
    <div>
      <div className="flex items-start justify-between mb-6">
        <div>
          <h1 className="text-xl font-bold text-gray-900 mb-1">Paramétrages</h1>
          <p className="text-sm text-gray-700">Matières, salles, établissements, messages et comptes.</p>
        </div>
        {tab !== "comptes" && (
          <span title="Matières, salles et établissements, en un fichier Excel">
            <Btn label="Exporter les référentiels" icon={Download} variant="ghost" onClick={doExportParametrages} />
          </span>
        )}
      </div>

      {/* Tabs */}
      <div className="flex gap-1 bg-gray-100 rounded-xl p-1 mb-6 w-fit">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition ${
              tab === t.key ? "bg-white shadow-sm text-gray-900" : "text-gray-700 hover:text-black"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ── Matières ── */}
      {tab === "matieres" && <ReferentielSection entite="matieres" label="Matière" labelPlural="matières" />}

      {/* ── Salles ── */}
      {tab === "salles" && <ReferentielSection entite="salles" label="Salle" labelPlural="salles" />}

      {/* ── Établissements ── */}
      {tab === "etablissements" && <EtablissementsSection />}

      {/* ── Messages-type ── */}
      {tab === "messages" && (
        <div className="flex gap-5 items-start">
          {/* Liste */}
          <div className="w-64 shrink-0 bg-white rounded-2xl border border-black/5 shadow-sm overflow-hidden">
            {loadingMsg ? (
              <div className="p-4 flex justify-center"><Spinner /></div>
            ) : (
              messages.map((mt, i) => (
                <button
                  key={mt.code}
                  onClick={() => selectMessage(mt)}
                  className={`w-full text-left px-4 py-3 text-sm transition ${
                    i > 0 ? "border-t border-gray-100" : ""
                  } ${selected?.code === mt.code ? "bg-red-50 font-semibold" : "hover:bg-gray-50 text-gray-700"}`}
                  style={selected?.code === mt.code ? { color: RED } : undefined}
                >
                  {MESSAGE_LABELS[mt.code] ?? mt.code}
                </button>
              ))
            )}
          </div>

          {/* Éditeur */}
          {selected && (
            <div className="flex-1 bg-white rounded-2xl border border-black/5 shadow-sm p-5 space-y-4">
              <div>
                <p className="text-xs font-semibold text-gray-700 uppercase tracking-wide mb-1">
                  {selected.code}
                </p>
                <h2 className="text-base font-bold text-gray-900">
                  {MESSAGE_LABELS[selected.code] ?? selected.code}
                </h2>
              </div>

              {MESSAGE_NON_EMAIL_CODES.has(selected.code) ? (
                <div className="rounded-lg bg-blue-50 border border-blue-100 px-4 py-3 text-xs text-blue-700">
                  {selected.code === "CONTACTS_SURVEILLANT"
                    ? "Ce n'est pas un email : ce contenu s'affiche dans l'encadré « Contacts utiles » des pages Accueil et Aujourd'hui de l'espace surveillant, et sur sa page « Contact » (menu du profil). Les numéros de téléphone et adresses e-mail y deviennent cliquables (appel direct sur mobile). L'encadré apparaît dès le premier clic sur « Enregistrer » ; videz le message pour le masquer."
                    : selected.code === "CONTACTS_CANDIDAT" || selected.code === "CONTACTS_EXAMINATEUR"
                    ? `Ce n'est pas un email : ce contenu s'affiche sur la page « Contact » de l'espace ${selected.code === "CONTACTS_CANDIDAT" ? "candidat" : "examinateur"} (menu du profil, en haut à droite). Les numéros de téléphone et adresses e-mail y deviennent cliquables. Remplacez les exemples puis cliquez sur « Enregistrer » : rien ne s'affiche avant.`
                    : "Ce n'est pas un email : ce contenu s'affiche tel quel dans un encadré du portail candidat — pas de sujet ni de variables ici."}
                </div>
              ) : (
                <Field label="Sujet de l'email">
                  <Input value={sujet} onChange={(e) => { setSujet(e.target.value); setSaveOk(false); }} />
                </Field>
              )}

              <Field label="Corps du message">
                <RichTextEditor
                  value={corps}
                  onChange={(html) => { setCorps(html); setSaveOk(false); }}
                />
              </Field>

              <div className="flex items-center gap-3">
                <Btn label={saving ? "Enregistrement…" : "Enregistrer"} onClick={saveMessage} disabled={saving} />
                {saveOk && <span className="text-sm text-green-600 flex items-center gap-1"><CheckCircle2 className="h-4 w-4" />Enregistré</span>}
              </div>

              {!MESSAGE_NON_EMAIL_CODES.has(selected.code) && (
                <div className="rounded-lg bg-gray-50 border border-gray-100 px-4 py-3 text-xs text-gray-700">
                  <p className="font-medium mb-1">Variables disponibles :</p>
                  <p className="font-mono">{(MESSAGE_VARIABLES[selected.code]?.vars ?? VARIABLES_GENERIQUES).join(" ")}</p>
                  {MESSAGE_VARIABLES[selected.code]?.aide && (
                    <p className="mt-1.5 text-gray-800">{MESSAGE_VARIABLES[selected.code].aide}</p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── Mots de passe ── */}
      {tab === "mdp" && (
        <div className="max-w-md">
          <div className="bg-white rounded-2xl border border-black/5 shadow-sm p-5 space-y-4">
            <h2 className="text-base font-semibold text-gray-900">Réinitialiser le mot de passe d&apos;un candidat</h2>
            <p className="text-sm text-gray-700">
              Saisissez l&apos;adresse email du candidat. Un nouveau mot de passe temporaire sera généré.
            </p>

            <Field label="Email candidat">
              <Input
                type="email"
                value={candidatEmail}
                onChange={(e) => { setCandidatEmail(e.target.value); setResetResult(null); setResetErr(""); }}
                placeholder="ex. prenom.nom@example.com"
              />
            </Field>

            <Btn
              label={resetting ? "Réinitialisation…" : "Générer un nouveau mot de passe"}
              onClick={doResetPassword}
              disabled={resetting || !candidatEmail.trim()}
              icon={RefreshCw}
            />

            <ErrorMsg msg={resetErr} />

            {resetResult && (
              <div className="rounded-xl bg-green-50 border border-green-100 px-4 py-3 space-y-1">
                <p className="text-sm font-semibold text-green-800">Mot de passe réinitialisé</p>
                <p className="text-sm text-green-700">Login : <span className="font-mono font-semibold">{resetResult.login}</span></p>
                <p className="text-sm text-green-700">Nouveau mdp : <span className="font-mono font-semibold">{resetResult.new_password}</span></p>
                <p className="text-xs text-green-500 mt-1">À communiquer au candidat par email.</p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── Comptes admin ── */}
      {tab === "comptes" && isSuperAdmin && (
        <div className="max-w-2xl space-y-6">
          <div className="bg-white rounded-2xl border border-black/5 shadow-sm p-5 space-y-5">
            <div className="flex items-start gap-3">
              <div className="h-9 w-9 rounded-xl bg-red-50 grid place-items-center shrink-0">
                <UserPlus className="h-4 w-4 text-[#C62828]" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-gray-900">Créer un compte admin</h2>
                <p className="text-sm text-gray-700 mt-0.5">Le compte peut se connecter dès sa création, avec ces identifiants.</p>
              </div>
            </div>

            {/* Identité : nom d'utilisateur et e-mail côte à côte */}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Nom d'utilisateur">
                <Input
                  autoComplete="off"
                  name="nouvel-admin-identifiant"
                  value={newAdminUsername}
                  onChange={(e) => setNewAdminUsername(e.target.value)}
                  placeholder="ex. jdupont"
                />
              </Field>
              <Field label="Adresse email (recommandé)">
                <Input
                  type="email"
                  autoComplete="off"
                  name="nouvel-admin-email"
                  value={newAdminEmail}
                  onChange={(e) => setNewAdminEmail(e.target.value)}
                  placeholder="prenom.nom@ensae.fr"
                />
                <p className="text-xs text-gray-700 pt-1">Permet d&apos;utiliser « Mot de passe oublié » sur la page de connexion.</p>
              </Field>
            </div>

            {/* Mot de passe (règles en dessous) et rôle */}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Mot de passe">
                <PasswordInput
                  value={newAdminPassword}
                  onChange={(e) => setNewAdminPassword(e.target.value)}
                  placeholder="••••••••"
                />
                <ReglesMotDePasse valeur={newAdminPassword} className="pt-2 !grid-cols-1" />
              </Field>
              <div className="space-y-1">
                <span className="block text-xs font-medium text-gray-800 uppercase tracking-wide">Rôle</span>
                <label
                  className={`flex items-start gap-3 rounded-xl border px-3 py-2.5 cursor-pointer transition ${newAdminSuperAdmin ? "border-amber-300 bg-amber-50" : "border-black/10 hover:bg-black/[0.02]"}`}
                >
                  <input
                    type="checkbox"
                    checked={newAdminSuperAdmin}
                    onChange={(e) => setNewAdminSuperAdmin(e.target.checked)}
                    className="mt-0.5 accent-[#C62828] cursor-pointer"
                  />
                  <span>
                    <span className="block text-sm font-medium text-gray-900">Compte super-admin</span>
                    <span className="block text-xs text-gray-700">Accès à cet onglet Administrateur (gestion des comptes) et au Monitoring.</span>
                  </span>
                </label>
              </div>
            </div>

            <ErrorMsg msg={adminErr} />

            <div className="flex justify-end border-t border-black/5 pt-4">
              <Btn
                label={creatingAdmin ? "Création…" : "Créer le compte"}
                icon={UserPlus}
                onClick={createAdmin}
                disabled={creatingAdmin || !newAdminUsername.trim() || !motDePasseValide(newAdminPassword)}
              />
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-black/5 shadow-sm overflow-hidden">
            {loadingAdmins ? (
              <div className="p-6 flex justify-center"><Spinner /></div>
            ) : adminAccounts.length === 0 ? (
              <p className="p-6 text-sm text-gray-700 text-center">Aucun compte admin.</p>
            ) : (
              adminAccounts.map((a, i) => (
                <div key={a.id} className={`px-5 py-4 flex items-center justify-between gap-3 ${i > 0 ? "border-t border-gray-100" : ""}`}>
                  <div className="flex items-start gap-2 min-w-0">
                    <Shield className={`h-4 w-4 shrink-0 mt-0.5 ${a.role === "super_admin" ? "text-amber-500" : "text-gray-700"}`} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-gray-900 truncate">{a.username}</span>
                        {a.username === monIdentifiant && (
                          <span className="text-[11px] font-semibold text-gray-900 bg-gray-100 border border-gray-300 rounded px-1.5 py-0.5 shrink-0">Vous</span>
                        )}
                        {a.role === "super_admin" && (
                          <span className="text-[11px] font-semibold uppercase tracking-wide text-amber-700 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5 shrink-0">
                            Super-admin
                          </span>
                        )}
                      </div>
                      {a.email ? (
                        <p className="text-xs text-gray-800 truncate">{a.email}</p>
                      ) : (
                        <p className="text-xs text-amber-800">Aucun email — « Mot de passe oublié » indisponible</p>
                      )}
                    </div>
                  </div>

                  {emailFor === a.id ? (
                    <div className="flex items-center gap-2 shrink-0">
                      <div className="w-52">
                        <Input
                          type="email"
                          autoFocus
                          value={emailValue}
                          onChange={(e) => setEmailValue(e.target.value)}
                          placeholder="prenom.nom@ensae.fr"
                        />
                      </div>
                      <Btn label="Enregistrer" small onClick={() => submitEmail(a)} />
                      <Btn label="Annuler" small variant="ghost" onClick={() => { setEmailFor(null); setEmailValue(""); }} />
                    </div>
                  ) : resetPwFor === a.id ? (
                    <div className="flex items-start gap-2 shrink-0">
                      <div className="w-56">
                        <PasswordInput
                          autoFocus
                          value={resetPwValue}
                          onChange={(e) => setResetPwValue(e.target.value)}
                          placeholder="Nouveau mot de passe"
                        />
                        <ReglesMotDePasse valeur={resetPwValue} className="pt-1.5 !grid-cols-1" />
                      </div>
                      <Btn label="Valider" small onClick={() => submitResetPassword(a)} disabled={!motDePasseValide(resetPwValue)} />
                      <Btn label="Annuler" small variant="ghost" onClick={() => { setResetPwFor(null); setResetPwValue(""); }} />
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 shrink-0">
                      <span className={`flex items-center gap-1.5 text-xs px-2 py-1 rounded-full border font-medium ${
                        a.actif ? "bg-green-50 text-green-800 border-green-200" : "bg-orange-50 text-orange-800 border-orange-200"
                      }`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${a.actif ? "bg-green-500" : "bg-orange-400"}`} />
                        {a.actif ? "Actif" : "Inactif"}
                      </span>
                      <Btn
                        label="Mot de passe"
                        icon={Key}
                        small
                        variant="ghost"
                        onClick={() => { setResetPwFor(a.id); setResetPwValue(""); setEmailFor(null); }}
                      />
                      {/* Son propre compte : ni désactivation, ni changement de rôle, ni suppression */}
                      <MenuLigne
                        nom={a.username}
                        actions={[
                          { libelle: "Modifier l'email", onClick: () => { setEmailFor(a.id); setEmailValue(a.email ?? ""); setResetPwFor(null); } },
                          ...(a.username === monIdentifiant ? [] : [
                            { libelle: a.role === "super_admin" ? "Retirer les droits super-admin" : "Promouvoir super-admin", onClick: () => toggleAdminRole(a) },
                            { libelle: a.actif ? "Désactiver le compte" : "Réactiver le compte", onClick: () => toggleAdminActif(a) },
                          ]),
                        ]}
                        onSupprimer={a.username === monIdentifiant ? undefined : () => deleteAdmin(a)}
                      />
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
