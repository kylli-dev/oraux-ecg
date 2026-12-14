"use client";

// Rubrique « Informations personnelles » du surveillant (menu du profil, en haut à droite).
// Lecture seule : identité, sessions d'oraux et récapitulatif des surveillances.
// Données : GET /surveillant/me/informations (backend/app/api/surveillant_portal.py).

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CalendarCheck, IdCard, User } from "lucide-react";
import { API_ESPACE } from "../../_espace/api";
import { RED, PageLoader, PageHeader, Alert } from "../_ui";
import { ServeurIndisponible } from "../../_espace/ui";

type Informations = {
  nom: string;
  prenom: string;
  email: string;
  plannings: string[];
  nb_creneaux: number;
  premiere_date: string | null;
  derniere_date: string | null;
};

type Ligne = [string, React.ReactNode];

function Rubrique({ icon, titre, lignes }: { icon: React.ReactNode; titre: string; lignes: Ligne[] }) {
  return (
    <section className="bg-white rounded-2xl border border-black/5 shadow-sm overflow-hidden">
      <h2 className="flex items-center gap-3 px-5 py-3.5 border-b border-gray-100 text-sm font-semibold text-gray-900">
        <span
          className="flex items-center justify-center h-8 w-8 rounded-lg shrink-0"
          style={{ backgroundColor: RED + "14", color: RED }}
        >
          {icon}
        </span>
        {titre}
      </h2>
      <dl className="divide-y divide-gray-100">
        {lignes.map(([label, valeur]) => (
          <div key={label} className="grid grid-cols-1 sm:grid-cols-[200px_1fr] gap-x-4 gap-y-0.5 px-5 py-3">
            <dt className="text-sm text-gray-700">{label}</dt>
            <dd className="text-sm font-medium text-gray-900 break-words">
              {valeur ?? <span className="italic font-normal text-gray-700">Non renseigné</span>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function formatDate(d: string) {
  return new Date(d + "T12:00:00").toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

export default function InformationsSurveillantPage() {
  const router = useRouter();
  const [infos, setInfos] = useState<Informations | null>(null);
  const [loading, setLoading] = useState(true);
  const [erreur, setErreur] = useState(false);

  useEffect(() => {
    const token = sessionStorage.getItem("surveillant_token");
    if (!token) { router.replace("/surveillant"); return; }
    fetch(`${API_ESPACE}/surveillant/me/informations`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        if (r.status === 401) {
          sessionStorage.removeItem("surveillant_token");
          router.replace("/surveillant");
          return;
        }
        if (!r.ok) throw new Error();
        setInfos(await r.json());
      })
      .catch(() => setErreur(true))
      .finally(() => setLoading(false));
  }, [router]);

  if (loading) return <PageLoader />;
  if (erreur) return <ServeurIndisponible />;
  if (!infos) return null;

  const periode = infos.premiere_date && infos.derniere_date
    ? infos.premiere_date === infos.derniere_date
      ? <span className="capitalize">{formatDate(infos.premiere_date)}</span>
      : <>du <span>{formatDate(infos.premiere_date)}</span> au <span>{formatDate(infos.derniere_date)}</span></>
    : null;

  return (
    <div className="max-w-3xl mx-auto px-4 py-10">
      <PageHeader
        icon={<IdCard className="h-6 w-6" />}
        title="Informations personnelles"
        subtitle="Les informations de votre compte surveillant."
      />
      <div className="space-y-6">
        <Rubrique
          icon={<User className="h-4 w-4" />}
          titre="Identité"
          lignes={[
            ["Nom", infos.nom],
            ["Prénom", infos.prenom],
            ["Adresse e-mail (identifiant)", infos.email],
          ]}
        />
        <Rubrique
          icon={<CalendarCheck className="h-4 w-4" />}
          titre="Mes surveillances"
          lignes={[
            ["Session(s) d'oraux", infos.plannings.length ? infos.plannings.join(", ") : null],
            ["Créneaux de surveillance", String(infos.nb_creneaux)],
            ["Période", periode],
          ]}
        />
        <Alert tone="info">
          Une information est inexacte ? Signalez-la à la{" "}
          <Link href="/surveillant/contact" className="font-semibold underline underline-offset-2">
            coordination des oraux
          </Link>
          , qui la corrigera.
        </Alert>
      </div>
    </div>
  );
}
