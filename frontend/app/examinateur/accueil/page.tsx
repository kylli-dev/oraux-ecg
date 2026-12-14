"use client";

import { API_ESPACE } from "../../_espace/api";
import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CalendarDays, CalendarRange, ChevronRight, KeyRound, Mail, PenLine } from "lucide-react";
import { RED, PageLoader } from "../_ui";
import { ServeurIndisponible, lireMe } from "../../_espace/ui";
import { DerouleJournee } from "../../_espace/deroule";

const API = API_ESPACE;

type ExaminateurMe = {
  id: number;
  nom: string;
  prenom: string;
  email: string;
  matieres: string[];
  a_un_mot_de_passe?: boolean;
};

// Champs utiles au résumé (le détail est sur la page planning)
type EpreuveResume = {
  id: number;
  date: string;
  heure_debut?: string;
  heure_fin?: string;
  matiere?: string;
  salle_intitule?: string | null;
  candidat_prenom?: string | null;
  candidat_nom?: string | null;
  candidat_id: number | null;
  note_statut: string | null;
  statut?: string | null;
};

function authHeaders() {
  const token = sessionStorage.getItem("examinateur_token") ?? "";
  return { Authorization: `Bearer ${token}` };
}

function formatDate(d: string) {
  return new Date(d + "T12:00:00").toLocaleDateString("fr-FR", {
    weekday: "long", day: "numeric", month: "long",
  });
}

const actions = [
  {
    href: "/examinateur/planning",
    icon: <CalendarDays className="h-5 w-5" />,
    label: "Mon planning",
    desc: "Vos créneaux d'oral un par un, avec les salles et les sujets.",
  },
  {
    href: "/examinateur/emploi-du-temps",
    icon: <CalendarRange className="h-5 w-5" />,
    label: "Emploi du temps",
    desc: "Vue d'ensemble de vos créneaux, jour par jour.",
  },
  {
    href: "/examinateur/notes",
    icon: <PenLine className="h-5 w-5" />,
    label: "Mes notes",
    desc: "Saisissez et validez les notes de vos candidats.",
  },
  {
    href: "/examinateur/changer-mot-de-passe",
    icon: <KeyRound className="h-5 w-5" />,
    label: "Changer mon mot de passe",
    desc: "Modifiez le mot de passe de votre compte examinateur.",
  },
];

export default function ExaminateurAccueilPage() {
  const router = useRouter();
  const [me, setMe] = useState<ExaminateurMe | null>(null);
  const [epreuves, setEpreuves] = useState<EpreuveResume[] | null>(null);
  const [loading, setLoading] = useState(true);
  // Serveur injoignable ou saturé (ex. 429) : message au lieu d'une page blanche
  const [erreur, setErreur] = useState(false);

  useEffect(() => {
    const token = sessionStorage.getItem("examinateur_token");
    if (!token) { router.replace("/examinateur"); return; }

    lireMe(`${API}/examinateur/me`, token)
      .then(({ status, data }) => {
        if (status === 401) { sessionStorage.removeItem("examinateur_token"); router.replace("/examinateur"); return; }
        if (data) setMe(data);
        else setErreur(true);
      })
      .finally(() => setLoading(false));

    // Résumé (épreuves, notes à saisir, prochaine journée) — chargé indépendamment :
    // en cas d'échec, les compteurs ne s'affichent simplement pas.
    fetch(`${API}/examinateur/me/epreuves`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => { if (Array.isArray(data)) setEpreuves(data); })
      .catch(() => {});
  }, [router]);

  if (loading) return <PageLoader />;
  if (erreur) return <ServeurIndisponible />;
  if (!me) return null;

  const initiales = `${me.prenom?.[0] ?? ""}${me.nom?.[0] ?? ""}`.toUpperCase();

  // Date du jour en heure locale (toISOString passe en UTC et décale la date la nuit)
  const n = new Date();
  const today = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
  const prochaine = epreuves ? [...new Set(epreuves.map((e) => e.date))].sort().find((d) => d >= today) : undefined;
  // 1. Notes en attente : épreuves commencées, avec un candidat présent, sans note validée
  const commencee = (e: EpreuveResume) => new Date(`${e.date}T${(e.heure_debut ?? "00:00").slice(0, 5)}:00`) <= n;
  const aNoter = (epreuves ?? []).filter((e) => e.candidat_id && e.statut !== "ABSENT" && commencee(e));
  const nbASaisir = aNoter.filter((e) => !e.note_statut).length;
  const nbProvisoires = aNoter.filter((e) => e.note_statut === "BROUILLON").length;

  // Déroulé de la prochaine journée : créneaux avec un candidat, dans l'ordre des heures
  const hm = (h?: string) => (h ?? "").slice(0, 5);
  const maintenant = `${String(n.getHours()).padStart(2, "0")}:${String(n.getMinutes()).padStart(2, "0")}`;
  const deroule = (epreuves ?? [])
    .filter((e) => e.date === prochaine && e.candidat_id)
    .sort((a, b) => hm(a.heure_debut).localeCompare(hm(b.heure_debut)))
    .map((e) => ({
      id: e.id,
      heure: hm(e.heure_debut),
      candidat: `${e.candidat_prenom ?? ""} ${e.candidat_nom ?? ""}`.trim(),
      detail: [me.matieres.length > 1 ? e.matiere : null, e.salle_intitule ? `Salle ${e.salle_intitule}` : "Salle à préciser"]
        .filter(Boolean).join(" · "),
      absent: e.statut === "ABSENT",
      enCours: prochaine === today && hm(e.heure_debut) <= maintenant && maintenant < hm(e.heure_fin),
    }));

  return (
    <div className="max-w-3xl mx-auto px-4 py-10">
      {/* ── Bienvenue ── */}
      <div className="relative overflow-hidden rounded-2xl bg-white border border-black/5 shadow-sm mb-6">
        <div className="p-6">
          <div className="flex flex-wrap items-center gap-4">
            <div
              className="h-14 w-14 rounded-2xl flex items-center justify-center text-lg font-bold text-white shadow-sm shrink-0"
              style={{ backgroundColor: RED }}
            >
              {initiales}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm text-gray-700">Bonjour,</p>
              <h1 className="text-2xl font-bold text-gray-900 truncate">
                {me.prenom} {me.nom}
              </h1>
              <p className="text-sm text-gray-700 flex items-center gap-1.5 mt-0.5 min-w-0">
                <Mail className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{me.email}</span>
              </p>
            </div>
          </div>

          {me.matieres.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-gray-700">
                Matière{me.matieres.length > 1 ? "s" : ""}
              </span>
              {me.matieres.map((m) => (
                <span
                  key={m}
                  className="text-xs font-semibold px-3 py-1 rounded-full"
                  style={{ backgroundColor: RED + "14", color: RED }}
                >
                  {m}
                </span>
              ))}
            </div>
          )}

          {(nbASaisir > 0 || nbProvisoires > 0) && (
            <Link
              href="/examinateur/notes"
              className="group mt-5 flex items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950 hover:bg-amber-100 transition"
            >
              <PenLine className="h-5 w-5 shrink-0 text-amber-800" />
              <p className="min-w-0 flex-1 text-sm">
                {nbASaisir > 0 && <strong>{nbASaisir} note{nbASaisir > 1 ? "s" : ""} à saisir</strong>}
                {nbASaisir > 0 && nbProvisoires > 0 && " · "}
                {nbProvisoires > 0 && <strong>{nbProvisoires} note{nbProvisoires > 1 ? "s" : ""} provisoire{nbProvisoires > 1 ? "s" : ""} à valider</strong>}
              </p>
              <span className="hidden sm:inline text-sm font-semibold whitespace-nowrap">Mes notes</span>
              <ChevronRight className="h-4 w-4 shrink-0 group-hover:translate-x-0.5 transition" />
            </Link>
          )}

          {epreuves && (prochaine ? (
            // Cliquable : « Mon planning » s'ouvre par défaut sur la journée la plus proche
            <Link
              href="/examinateur/planning"
              className="group mt-5 flex items-center gap-3 rounded-xl bg-gray-50 border border-gray-100 px-4 py-3 hover:bg-white hover:border-gray-300 hover:shadow-sm transition"
            >
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-medium uppercase tracking-wide text-gray-700">Prochaine journée</p>
                <p className="text-lg font-bold text-gray-900 first-letter:uppercase truncate">
                  {prochaine === today ? "aujourd'hui" : formatDate(prochaine)}
                </p>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-gray-700 group-hover:translate-x-0.5 transition" />
            </Link>
          ) : (
            <div className="mt-5 rounded-xl bg-gray-50 border border-gray-100 px-4 py-3">
              <p className="text-[11px] font-medium uppercase tracking-wide text-gray-700">Prochaine journée</p>
              <p className="text-lg font-bold text-gray-900">Aucune prévue</p>
            </div>
          ))}
        </div>
      </div>

      {/* ── Déroulé de la prochaine journée ── */}
      {prochaine && (
        <DerouleJournee
          className="mb-6"
          titre={prochaine === today ? "Votre journée" : `Votre journée du ${formatDate(prochaine)}`}
          lignes={deroule}
          href="/examinateur/planning"
          lienLabel="Mon planning"
        />
      )}

      {/* ── Accès rapides ── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {actions.map((a) => (
          <Link
            key={a.href}
            href={a.href}
            className="group flex items-center gap-4 bg-white rounded-2xl border border-black/5 shadow-sm p-5 transition hover:shadow-md hover:-translate-y-0.5 hover:border-[#C62828]/30"
          >
            <div
              className="flex-shrink-0 flex items-center justify-center h-11 w-11 rounded-xl transition group-hover:scale-105"
              style={{ backgroundColor: RED + "14", color: RED }}
            >
              {a.icon}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-gray-900">{a.label}</p>
              <p className="text-xs text-gray-700 mt-0.5">{a.desc}</p>
            </div>
            <ChevronRight className="h-4 w-4 text-gray-700 shrink-0 transition group-hover:translate-x-0.5 group-hover:text-[#C62828]" />
          </Link>
        ))}
      </div>
    </div>
  );
}
