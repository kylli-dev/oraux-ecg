"use client";

// Rubrique « Informations personnelles » du candidat (menu du profil, en haut à droite).
// Lecture seule : les données viennent de l'import du concours ; une correction passe par
// le service des admissions. Données : GET /portal/me/informations (backend/app/api/portal.py).

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { IdCard, School, User } from "lucide-react";
import { RED, PageLoader, PageHeader, Alert } from "../_ui";

const API_BASE = process.env.NEXT_PUBLIC_PORTAL_API_URL ?? "http://localhost:8000";

type Informations = {
  civilite: string | null;
  nom: string;
  prenom: string;
  date_naissance: string | null;
  email: string;
  tel_portable: string | null;
  cp: string | null;
  ville: string | null;
  libelle_pays: string | null;
  code_candidat: string | null;
  numero_ine: string | null;
  classe: string | null;
  profil: string | null;
  etablissement: string | null;
  ville_etablissement: string | null;
  departement_etablissement: string | null;
  handicape: boolean | null;
  planning: string | null;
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

export default function InformationsPersonnellesPage() {
  const router = useRouter();
  const [infos, setInfos] = useState<Informations | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const token = sessionStorage.getItem("candidat_token");
    if (!token) { router.replace("/candidat"); return; }
    fetch(`${API_BASE}/portal/me/informations`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        if (r.status === 401) {
          sessionStorage.removeItem("candidat_token");
          router.replace("/candidat");
          return;
        }
        if (!r.ok) throw new Error("Impossible de charger vos informations.");
        setInfos(await r.json());
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [router]);

  if (loading) return <PageLoader />;

  const v = (s: string | null | undefined) => (s && s.trim() ? s : null);
  const adresse = infos ? [v(infos.cp), v(infos.ville)].filter(Boolean).join(" ") || null : null;
  const lycee = infos
    ? [v(infos.ville_etablissement), v(infos.departement_etablissement) && `(${infos.departement_etablissement})`]
        .filter(Boolean).join(" ") || null
    : null;

  return (
    <div className="max-w-3xl mx-auto px-4 py-10">
      <PageHeader
        icon={<IdCard className="h-6 w-6" />}
        title="Informations personnelles"
        subtitle="Les informations transmises par le concours pour votre dossier d'oral."
      />

      {error && <Alert tone="error" className="mb-6">{error}</Alert>}

      {infos && (
        <div className="space-y-6">
          <Rubrique
            icon={<User className="h-4 w-4" />}
            titre="Identité et coordonnées"
            lignes={[
              ["Civilité", v(infos.civilite)],
              ["Nom", infos.nom],
              ["Prénom", infos.prenom],
              ["Date de naissance", v(infos.date_naissance)],
              ["Adresse e-mail", infos.email],
              ["Téléphone portable", v(infos.tel_portable)],
              ["Code postal et ville", adresse],
              ["Pays", v(infos.libelle_pays)],
            ]}
          />
          <Rubrique
            icon={<School className="h-4 w-4" />}
            titre="Scolarité et concours"
            lignes={[
              ["Numéro de candidat", v(infos.code_candidat)],
              ["Numéro INE", v(infos.numero_ine)],
              ["Classe", v(infos.classe)],
              ["Filière", v(infos.profil)],
              ["Établissement", v(infos.etablissement)],
              ["Ville de l'établissement", lycee],
              ["Session d'oraux", v(infos.planning)],
              ["Aménagement (handicap)", infos.handicape == null ? null : infos.handicape ? "Oui" : "Non"],
            ]}
          />
          <Alert tone="info">
            Une information est inexacte ? Ces données proviennent de votre dossier de concours :
            signalez toute erreur au{" "}
            <Link href="/candidat/contact" className="font-semibold underline underline-offset-2">
              service des admissions
            </Link>
            , qui la corrigera.
          </Alert>
        </div>
      )}
    </div>
  );
}
