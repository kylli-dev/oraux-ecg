"use client";

import { API_ESPACE } from "../../_espace/api";
import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CalendarCheck, CalendarRange, ChevronRight, KeyRound, ListChecks, Mail } from "lucide-react";
import { RED, PageLoader } from "../_ui";
import { ContactsUtiles } from "../_contacts";
import { ServeurIndisponible, lireMe } from "../../_espace/ui";
import { DerouleJournee } from "../../_espace/deroule";

const API = API_ESPACE;

// Champs utiles au résumé (le détail est sur la page planning)
type EpreuveResume = {
  id: number;
  matiere?: string;
  date: string;
  heure_debut: string;
  heure_fin: string;
  preparation_minutes: number | null;
  candidat_prenom: string | null;
  candidat_nom: string | null;
  salle_intitule: string | null;
  candidat_id: number | null;
  statut: string;
};

function formatDate(d: string) {
  return new Date(d + "T12:00:00").toLocaleDateString("fr-FR", {
    weekday: "long", day: "numeric", month: "long",
  });
}

const actions = [
  {
    href: "/surveillant/planning",
    icon: <ListChecks className="h-5 w-5" />,
    label: "Liste & présences",
    desc: "Vos créneaux un par un, pour pointer les présents et les absents.",
  },
  {
    href: "/surveillant/emploi-du-temps",
    icon: <CalendarRange className="h-5 w-5" />,
    label: "Emploi du temps",
    desc: "Vue d'ensemble de vos créneaux de surveillance, jour par jour.",
  },
  {
    href: "/surveillant/changer-mot-de-passe",
    icon: <KeyRound className="h-5 w-5" />,
    label: "Changer mon mot de passe",
    desc: "Modifiez le mot de passe de votre compte surveillant.",
  },
];

export default function SurveillantAccueilPage() {
  const router = useRouter();
  const [me, setMe] = useState<{ nom: string; prenom: string; email: string } | null>(null);
  const [epreuves, setEpreuves] = useState<EpreuveResume[] | null>(null);
  const [loading, setLoading] = useState(true);
  // Serveur injoignable ou saturé (ex. 429) : message au lieu d'une page blanche
  const [erreur, setErreur] = useState(false);

  useEffect(() => {
    const token = sessionStorage.getItem("surveillant_token");
    if (!token) { router.replace("/surveillant"); return; }
    lireMe(`${API}/surveillant/me`, token)
      .then(({ status, data }) => {
        if (status === 401) { sessionStorage.removeItem("surveillant_token"); router.replace("/surveillant"); return; }
        if (data) setMe(data);
        else setErreur(true);
      })
      .finally(() => setLoading(false));

    // Résumé (créneaux, candidats, prochaine journée) — chargé indépendamment :
    // en cas d'échec, les compteurs ne s'affichent simplement pas.
    fetch(`${API}/surveillant/me/epreuves`, { headers: { Authorization: `Bearer ${token}` } })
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
  const minutes = n.getHours() * 60 + n.getMinutes();
  const enMin = (h: string) => { const [hh, mm] = h.split(":").map(Number); return hh * 60 + (mm || 0); };
  // Jour J : prochain candidat (ou celui en cours) pour la carte « Aujourd'hui »
  const duJour = (epreuves ?? []).filter((e) => e.date === today && e.candidat_id);
  const suivant = duJour
    .filter((e) => enMin(e.heure_fin) > minutes)
    .sort((a, b) => a.heure_debut.localeCompare(b.heure_debut))[0];

  // Prochain passage : créneaux avec un candidat (les créneaux vides ne demandent rien
  // au surveillant) pas encore terminés à l'heure qu'il est
  const prochaine = epreuves
    ?.filter((e) => e.candidat_id && (e.date > today || (e.date === today && enMin(e.heure_fin) > minutes)))
    .map((e) => e.date)
    .sort()[0];

  // Déroulé du jour du prochain passage : créneaux avec un candidat, dans l'ordre des heures
  const matieresDuJour = new Set((epreuves ?? []).filter((e) => e.date === prochaine).map((e) => e.matiere));
  const deroule = (epreuves ?? [])
    .filter((e) => e.date === prochaine && e.candidat_id)
    .sort((a, b) => a.heure_debut.localeCompare(b.heure_debut) || (a.salle_intitule ?? "").localeCompare(b.salle_intitule ?? ""))
    .map((e) => ({
      id: e.id,
      heure: e.heure_debut.slice(0, 5),
      candidat: `${e.candidat_prenom ?? ""} ${e.candidat_nom ?? ""}`.trim(),
      detail: [matieresDuJour.size > 1 ? e.matiere : null, e.salle_intitule ? `Salle ${e.salle_intitule}` : "Salle à préciser"]
        .filter(Boolean).join(" · "),
      absent: e.statut === "ABSENT",
      enCours: prochaine === today && enMin(e.heure_debut) <= minutes && minutes < enMin(e.heure_fin),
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
            <div className="min-w-0 flex-1 basis-40">
              <p className="text-sm text-gray-700">Bonjour,</p>
              <h1 className="text-2xl font-bold text-gray-900 truncate">
                {me.prenom} {me.nom}
              </h1>
              <p className="text-sm text-gray-700 flex items-center gap-1.5 mt-0.5 min-w-0">
                <Mail className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{me.email}</span>
              </p>
            </div>
            <span
              className="text-xs font-semibold px-3 py-1 rounded-full"
              style={{ backgroundColor: RED + "14", color: RED }}
            >
              Surveillance des oraux
            </span>
          </div>

          {epreuves && (prochaine ? (
            // Cliquable : mène à la page « Aujourd'hui » (prochain candidat et déroulé du jour)
            <Link
              href="/surveillant/aujourdhui"
              className="group mt-5 flex items-center gap-3 rounded-xl bg-gray-50 border border-gray-100 px-4 py-3 hover:bg-white hover:border-gray-300 hover:shadow-sm transition"
            >
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-medium uppercase tracking-wide text-gray-700">Prochain passage</p>
                <p className="text-lg font-bold text-gray-900 first-letter:uppercase truncate">
                  {prochaine === today ? "aujourd'hui" : formatDate(prochaine)}
                </p>
              </div>
              <ChevronRight className="h-5 w-5 shrink-0 text-gray-700 group-hover:translate-x-0.5 transition" />
            </Link>
          ) : (
            <div className="mt-5 rounded-xl bg-gray-50 border border-gray-100 px-4 py-3">
              <p className="text-[11px] font-medium uppercase tracking-wide text-gray-700">Prochain passage</p>
              <p className="text-lg font-bold text-gray-900">Aucun prévu</p>
            </div>
          ))}
        </div>
      </div>

      {/* ── Jour J : accès direct au mode « Aujourd'hui » ── */}
      {duJour.length > 0 && (
        <Link
          href="/surveillant/aujourdhui"
          className="group mb-6 flex items-center gap-4 rounded-2xl p-5 text-white shadow-sm transition hover:shadow-md hover:-translate-y-0.5"
          style={{ backgroundColor: RED }}
        >
          <div className="flex-shrink-0 flex items-center justify-center h-12 w-12 rounded-xl bg-white/15">
            <CalendarCheck className="h-6 w-6" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-base font-bold">Aujourd&apos;hui : {duJour.length} candidat{duJour.length > 1 ? "s" : ""} à surveiller</p>
            <p className="text-sm text-white/90 truncate">
              {suivant
                ? `${enMin(suivant.heure_debut) <= minutes ? "En cours" : "Prochain"} : ${`${suivant.candidat_prenom ?? ""} ${suivant.candidat_nom ?? ""}`.trim()} à ${suivant.heure_debut}${suivant.salle_intitule ? `, salle ${suivant.salle_intitule}` : ""}`
                : "Tous les passages de la journée sont terminés."}
            </p>
          </div>
          <ChevronRight className="h-5 w-5 shrink-0 transition group-hover:translate-x-0.5" />
        </Link>
      )}

      {/* ── Déroulé du jour du prochain passage ── */}
      {prochaine && (
        <DerouleJournee
          className="mb-6"
          titre={prochaine === today ? "Votre journée" : `Votre journée du ${formatDate(prochaine)}`}
          lignes={deroule}
          href={prochaine === today ? "/surveillant/aujourdhui" : "/surveillant/planning"}
          lienLabel={prochaine === today ? "Aujourd'hui" : "Liste & présences"}
        />
      )}

      <ContactsUtiles className="mb-6" />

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
