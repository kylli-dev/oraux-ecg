"""
Interface de gestion des candidats pour le service des admissions.
Permet de visualiser la fiche, l'inscription et la liste d'attente d'un candidat,
et d'assigner / désinscrire / préréserver des triplets de créneaux.
"""
from collections import defaultdict
from datetime import date as Date, datetime, timezone, time
from typing import List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.admin_guard import require_admin
from app.db.deps import get_db
from app.models.candidat import Candidat
from app.models.demi_journee import DemiJournee
from app.models.epreuve import Epreuve
from app.models.planning import Planning
from app.models.inscription import Inscription, InscriptionEpreuve
from app.models.liste_attente import ListeAttente
from app.services.inscriptions import annuler_inscriptions_orphelines, epreuves_valides
from app.services.publication import epreuve_publiable, manques_publication
from app.services.triplets import GroupeTriplet, choisir_epreuves, groupes_du_jour, groupes_pour_profil

router = APIRouter(
    prefix="/admin/gestion-candidats",
    tags=["gestion-candidats"],
    dependencies=[Depends(require_admin)],
)


# ── Schemas ────────────────────────────────────────────────────────────────────

class CandidatListeItem(BaseModel):
    id: int
    nom: str
    prenom: str
    email: str
    code_candidat: Optional[str] = None
    civilite: Optional[str] = None
    is_inscrit: bool
    inscription_id: Optional[int] = None
    is_liste_attente: bool
    statut: str
    profil: Optional[str] = None
    commentaire: Optional[str] = None
    handicape: Optional[bool] = None


class TripletEpreuveOut(BaseModel):
    id: int
    matiere: str
    heure_debut: str
    heure_fin: str
    statut: str = "ATTRIBUEE"
    preparation_minutes: Optional[int] = None  # la préparation précède heure_debut
    # Affectations de l'épreuve — renseignées pour l'inscription de la fiche candidat
    # (_build_inscription_out), vides ailleurs
    salle_intitule: Optional[str] = None
    examinateur_id: Optional[int] = None
    examinateur_nom: Optional[str] = None
    examinateur_prenom: Optional[str] = None
    examinateur2_nom: Optional[str] = None
    examinateur2_prenom: Optional[str] = None
    surveillant_id: Optional[int] = None
    surveillant_nom: Optional[str] = None
    surveillant_prenom: Optional[str] = None
    surveillant2_nom: Optional[str] = None
    surveillant2_prenom: Optional[str] = None


class TripletOut(BaseModel):
    date: Date
    heure_debut: str        # "HH:MM"
    epreuves: List[TripletEpreuveOut]
    type_slot: str          # "LIBRE" | "PRERESERVEE" | "ATTRIBUEE" | "INCOMPLET" | "INDISPONIBLE"
    candidat_id: Optional[int] = None
    candidat_nom: Optional[str] = None
    candidat_prenom: Optional[str] = None
    motif: Optional[str] = None  # explication lisible du statut (résumé en une phrase)
    details: List[str] = []      # une ligne par épreuve : son état et, si elle bloque, pourquoi
    cle: Optional[str] = None      # identifiant du triplet dans la journée (voir services/triplets)
    numero: Optional[int] = None   # numéro de la matrice de la journée type (T5 → 5)
    # Triplet libre mais invisible des candidats : ce qui manque, une ligne par épreuve
    # (« Maths 08:30 : surveillant ») — voir services/publication
    manques_publication: List[str] = []


class InscriptionOut(BaseModel):
    id: int
    date: Date
    epreuves: List[TripletEpreuveOut]


class ListeAttenteDate(BaseModel):
    date: Date


class IncidentOut(BaseModel):
    epreuve_id: int
    date: Date
    matiere: str
    heure_debut: str
    texte: str
    signale_le: Optional[str] = None  # ISO UTC
    signale_par: Optional[str] = None


class FicheOut(BaseModel):
    id: int
    nom: str
    prenom: str
    email: str
    civilite: Optional[str] = None
    code_candidat: Optional[str] = None
    numero_ine: Optional[str] = None
    profil: Optional[str] = None
    tel_portable: Optional[str] = None
    handicape: Optional[bool] = None
    classe: Optional[str] = None
    etablissement: Optional[str] = None
    ville_etablissement: Optional[str] = None
    qualite: Optional[str] = None
    commentaire: Optional[str] = None
    inscription: Optional[InscriptionOut] = None
    liste_attente: List[ListeAttenteDate] = []
    incidents: List[IncidentOut] = []  # signalés par les surveillants sur ses créneaux


class CommentaireIn(BaseModel):
    commentaire: Optional[str] = Field(default=None, max_length=2000)


class InscrireIn(BaseModel):
    date: Date
    heure_debut: str        # "HH:MM"
    # Épreuves du triplet choisi dans la liste (GET /triplets). Absent : triplet retrouvé par
    # son heure de début (plusieurs triplets peuvent pourtant commencer à la même heure).
    epreuve_ids: Optional[List[int]] = None


class ListeAttenteAdminDate(BaseModel):
    date: Date
    created_at: datetime


class ListeAttenteAdminItem(BaseModel):
    id: int
    nom: str
    prenom: str
    email: str
    code_candidat: Optional[str] = None
    civilite: Optional[str] = None
    profil: Optional[str] = None
    handicape: Optional[bool] = None
    dates: List[ListeAttenteAdminDate]
    premier_enregistrement: datetime


class JourneeInscritItem(BaseModel):
    candidat_id: int
    candidat_nom: str
    candidat_prenom: str
    candidat_code: Optional[str] = None
    candidat_profil: Optional[str] = None
    candidat_classe: Optional[str] = None
    inscription_id: int
    epreuves: List[TripletEpreuveOut]


class EpreuveDisponibleOut(BaseModel):
    id: int
    date: Date
    demi_journee_type: str
    matiere: str
    heure_debut: str
    heure_fin: str
    statut: str
    preparation_minutes: Optional[int] = None


class InscrireDirectIn(BaseModel):
    epreuve_ids: List[int]


# ── Helpers ────────────────────────────────────────────────────────────────────

def _now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _parse_time(s: str) -> time:
    h, m = s.split(":")
    return time(int(h), int(m))


def _get_active_inscription(candidat_id: int, db: Session) -> Optional[Inscription]:
    insc = db.query(Inscription).filter_by(candidat_id=candidat_id, statut="ACTIVE").first()
    if insc is not None and not epreuves_valides(insc):
        # Inscription vidée par la suppression de ses épreuves : on l'annule plutôt que de
        # la traiter comme une inscription réelle (sinon fiche en erreur 500).
        annuler_inscriptions_orphelines(db)
        db.commit()
        return None
    return insc


def _cancel_inscription(insc: Inscription, new_statut: str, db: Session) -> None:
    for e in epreuves_valides(insc):
        e.candidat_id = None
        e.statut = new_statut
    insc.statut = "ANNULEE"
    insc.cancelled_at = _now()


def _build_inscription_out(insc: Inscription, db: Session) -> InscriptionOut:
    epreuves_out = []
    date_val = None
    for e in epreuves_valides(insc):
        dj = db.get(DemiJournee, e.demi_journee_id)
        if date_val is None:
            date_val = dj.date
        epreuves_out.append(TripletEpreuveOut(
            id=e.id,
            matiere=e.matiere,
            heure_debut=str(e.heure_debut)[:5],
            heure_fin=str(e.heure_fin)[:5], preparation_minutes=e.preparation_minutes,
            salle_intitule=e.salle.intitule if e.salle else None,
            examinateur_id=e.examinateur_id,
            examinateur_nom=e.examinateur.nom if e.examinateur else None,
            examinateur_prenom=e.examinateur.prenom if e.examinateur else None,
            examinateur2_nom=e.examinateur2.nom if e.examinateur2 else None,
            examinateur2_prenom=e.examinateur2.prenom if e.examinateur2 else None,
            surveillant_id=e.surveillant_id,
            surveillant_nom=e.surveillant.nom if e.surveillant else None,
            surveillant_prenom=e.surveillant.prenom if e.surveillant else None,
            surveillant2_nom=e.surveillant2.nom if e.surveillant2 else None,
            surveillant2_prenom=e.surveillant2.prenom if e.surveillant2 else None,
        ))
    epreuves_out.sort(key=lambda x: x.heure_debut)
    return InscriptionOut(id=insc.id, date=date_val, epreuves=epreuves_out)


# ── Routes ─────────────────────────────────────────────────────────────────────

@router.get("/{planning_id}/candidats", response_model=List[CandidatListeItem])
def list_candidats_gestion(planning_id: int, db: Session = Depends(get_db)):
    """Liste tous les candidats d'un planning avec leur statut d'inscription (batch, sans N+1)."""
    from app.api.portal import _profil_effectif  # import local, comme _matiere_exclue
    candidats = (
        db.query(Candidat)
        .filter_by(planning_id=planning_id)
        .order_by(Candidat.nom, Candidat.prenom)
        .all()
    )
    if not candidats:
        return []

    cids = [c.id for c in candidats]

    # Batch : une seule requête pour les inscriptions actives
    inscriptions = {
        insc.candidat_id: insc
        for insc in db.query(Inscription)
        .filter(Inscription.candidat_id.in_(cids), Inscription.statut == "ACTIVE")
        .all()
    }

    # Batch : une seule requête pour la liste d'attente
    listes_attente = {
        la.candidat_id
        for la in db.query(ListeAttente)
        .filter(ListeAttente.candidat_id.in_(cids))
        .all()
    }

    return [
        CandidatListeItem(
            id=c.id,
            nom=c.nom,
            prenom=c.prenom,
            email=c.email,
            code_candidat=c.code_candidat,
            civilite=c.civilite,
            is_inscrit=c.id in inscriptions,
            inscription_id=inscriptions[c.id].id if c.id in inscriptions else None,
            # Un candidat inscrit n'est plus en attente, même si une ancienne entrée subsiste
            is_liste_attente=c.id in listes_attente and c.id not in inscriptions,
            statut=c.statut,
            profil=_profil_effectif(c) or None,
            handicape=c.handicape,
            commentaire=c.commentaire,
        )
        for c in candidats
    ]


@router.get("/candidat/{candidat_id}/fiche", response_model=FicheOut)
def get_fiche(candidat_id: int, db: Session = Depends(get_db)):
    """Retourne la fiche complète d'un candidat (profil + inscription + liste d'attente)."""
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat not found")

    insc = _get_active_inscription(candidat_id, db)
    # Un candidat inscrit n'est plus en liste d'attente (cohérent avec la liste admin)
    la_dates = [] if insc else [
        ListeAttenteDate(date=la.date)
        for la in db.query(ListeAttente).filter_by(candidat_id=candidat_id).order_by(ListeAttente.date).all()
    ]

    return FicheOut(
        id=c.id,
        nom=c.nom,
        prenom=c.prenom,
        email=c.email,
        civilite=c.civilite,
        code_candidat=c.code_candidat,
        numero_ine=c.numero_ine,
        profil=c.profil,
        tel_portable=c.tel_portable,
        handicape=c.handicape,
        classe=c.classe,
        etablissement=c.etablissement,
        ville_etablissement=c.ville_etablissement,
        qualite=c.qualite,
        commentaire=c.commentaire,
        inscription=_build_inscription_out(insc, db) if insc else None,
        liste_attente=la_dates,
        incidents=[
            IncidentOut(
                epreuve_id=e.id, date=dj.date, matiere=e.matiere, heure_debut=str(e.heure_debut)[:5],
                texte=e.incident, signale_par=e.incident_par,
                signale_le=e.incident_le.replace(tzinfo=timezone.utc).isoformat() if e.incident_le else None,
            )
            for e, dj in db.query(Epreuve, DemiJournee)
            .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
            .filter(Epreuve.candidat_id == candidat_id, Epreuve.incident.isnot(None))
            .order_by(DemiJournee.date, Epreuve.heure_debut)
            .all()
        ],
    )


@router.put("/candidat/{candidat_id}/commentaire")
def set_commentaire(candidat_id: int, body: CommentaireIn, db: Session = Depends(get_db)):
    """Enregistre le commentaire libre des admins sur la fiche (vide = supprimé)."""
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat not found")
    c.commentaire = (body.commentaire or "").strip() or None
    db.commit()
    return {"candidat_id": candidat_id, "commentaire": c.commentaire}


_PROFIL_EXCLUSION_ADMIN: dict = {"HGG": "ESH", "ESH": "HGG"}

# Statut d'une épreuve MANQUANTE (aucune épreuve de cette matière n'existe à l'horaire
# attendu par la rotation) — jamais stocké en base, uniquement renvoyé à la Vue triplets.
STATUT_MANQUANTE = "MANQUANTE"


def _libelle_epreuve(e) -> str:
    return f"{e.matiere} {str(e.heure_debut)[:5]}–{str(e.heure_fin)[:5]}"


def _etat_epreuve(e) -> str:
    """Décrit en clair l'état d'une épreuve — et, si elle n'est pas libre, pourquoi."""
    if e.statut == "LIBRE":
        return "libre"
    if e.statut == "PRERESERVEE":
        return "préréservée (mise de côté sans candidat)"
    if e.statut == "ATTRIBUEE":
        if e.candidat:
            return f"attribuée à {e.candidat.nom} {e.candidat.prenom}".strip()
        return "attribuée à un candidat"
    if e.statut == "ABSENT":
        return "candidat marqué absent sur cette épreuve"
    if e.statut == "CREE":
        return "créée mais pas encore ouverte aux inscriptions"
    if e.statut == "ANNULEE":
        return "annulée"
    return f"statut {e.statut}"


def _details_epreuves(eps: list) -> List[str]:
    return [f"{_libelle_epreuve(e)} : {_etat_epreuve(e)}" for e in sorted(eps, key=lambda e: e.heure_debut)]


def _triplet_incomplet(groupe: GroupeTriplet, date) -> Optional[TripletOut]:
    """
    Triplet qui ne peut pas être complet : au moins une de ses cases n'a aucune épreuve
    LIBRE/PRERESERVEE. Renvoie un triplet INCOMPLET qui détaille, matière par matière, ce qui
    est disponible et ce qui bloque — ou None si aucune de ses épreuves n'est disponible
    (rien d'exploitable à signaler : c'est alors un triplet déjà attribué, reconstruit à
    part, ou un créneau sans aucune épreuve).
    """
    presentes: list = []      # épreuves réelles (disponibles ou non) du triplet
    manquantes: list = []     # (matiere, heure) sans aucune épreuve dans le planning
    details: List[str] = []
    nb_dispo = 0
    matieres_groupe = [m for m, _ in groupe.cases]
    for (matiere, heure), existantes in groupe.cases.items():
        dispo = [e for e in existantes if e.statut in ("LIBRE", "PRERESERVEE")]
        if dispo:
            presentes.append(dispo[0])
            nb_dispo += 1
            continue
        if existantes:
            presentes.append(existantes[0])
            raisons = "; ".join(_etat_epreuve(e) for e in existantes)
            pluriel = f" (les {len(existantes)} salles en parallèle)" if len(existantes) > 1 else ""
            details.append(f"✗ {_libelle_epreuve(existantes[0])} : non disponible{pluriel} — {raisons}")
        else:
            manquantes.append((matiere, heure))
            details.append(
                f"✗ {matiere} {str(heure)[:5]} : aucune épreuve de {matiere} n'existe à cet horaire — "
                f"la journée compte moins de créneaux de {matiere} que d'autres matières "
                "(salle ou créneau non créé dans le planning)"
            )
    if nb_dispo == 0:
        return None
    if nb_dispo == 0:
        return None

    for e in presentes:
        if e.statut in ("LIBRE", "PRERESERVEE"):
            details.append(f"✓ {_libelle_epreuve(e)} : {_etat_epreuve(e)}")

    dispo_noms = [e.matiere for e in presentes if e.statut in ("LIBRE", "PRERESERVEE")]
    bloquantes_noms = [m for m in matieres_groupe if m not in dispo_noms]
    motif = (
        f"Triplet incomplet : {', '.join(bloquantes_noms)} "
        f"{'ne sont pas disponibles' if len(bloquantes_noms) > 1 else 'n’est pas disponible'} "
        f"pour cette rotation, donc {', '.join(dispo_noms)} "
        f"{'restent inutilisables' if len(dispo_noms) > 1 else 'reste inutilisable'} "
        "(impossible de proposer un triplet complet à un candidat tant que le blocage n'est pas levé)."
    )
    epreuves_out = [
        TripletEpreuveOut(
            id=e.id, matiere=e.matiere,
            heure_debut=str(e.heure_debut)[:5], heure_fin=str(e.heure_fin)[:5], preparation_minutes=e.preparation_minutes, statut=e.statut,
        )
        for e in presentes
    ] + [
        # id négatif : épreuve fictive, jamais envoyée aux actions préréserver/libérer
        # (un triplet INCOMPLET n'est pas éditable).
        TripletEpreuveOut(
            id=-(idx + 1), matiere=m, heure_debut=str(h)[:5], heure_fin="", statut=STATUT_MANQUANTE,
        )
        for idx, (m, h) in enumerate(manquantes)
    ]
    return TripletOut(
        date=date,
        heure_debut=str(groupe.heure_ref)[:5],
        epreuves=sorted(epreuves_out, key=lambda x: x.heure_debut),
        type_slot="INCOMPLET",
        motif=motif,
        details=details,
        cle=groupe.cle,
        numero=groupe.numero,
    )


def _triplets_pour_groupe(all_epreuves: list, date, seen_global: set, inclure_incomplets: bool = False) -> list:
    """Triplets d'un groupe d'épreuves (un profil ou la journée entière), voir _triplets_depuis_groupes."""
    return _triplets_depuis_groupes(groupes_du_jour(all_epreuves, ecart_historique=True), date, seen_global, inclure_incomplets)


def _triplets_depuis_groupes(groupes: list, date, seen_global: set, inclure_incomplets: bool = False) -> list:
    """
    Triplets DISPONIBLES (LIBRE/PRERESERVEE) parmi les triplets possibles de la journée —
    même composition que le portail candidat (services/triplets).

    Ne considère jamais les épreuves ATTRIBUEE : avec du dédoublement (plusieurs épreuves
    en parallèle sur la même matière + heure), on ne sait pas quelle salle parallèle
    correspond à quel candidat — mélanger une salle ATTRIBUEE à une autre salle LIBRE de la
    même case (matière, heure) produirait un faux triplet. Les triplets déjà attribués sont
    donc reconstruits séparément, à partir des vraies inscriptions (voir get_triplets_admin).
    """
    result = []
    for groupe in groupes:
        assigned = None
        if not inclure_incomplets:
            # Écrans d'inscription : avec des salles en parallèle, un triplet entièrement libre
            # (sinon entièrement préréservé) plutôt qu'un mélange des deux
            assigned = choisir_epreuves(groupe, ("LIBRE",)) or choisir_epreuves(groupe, ("PRERESERVEE",))
        assigned = assigned or choisir_epreuves(groupe, ("LIBRE", "PRERESERVEE"))
        if not assigned:
            if inclure_incomplets:
                incomplet = _triplet_incomplet(groupe, date)
                if incomplet:
                    key_inc = ("INCOMPLET", tuple((e.matiere, e.heure_debut, e.id if e.id > 0 else 0) for e in incomplet.epreuves))
                    if key_inc not in seen_global:
                        seen_global.add(key_inc)
                        result.append(incomplet)
            continue

        key = frozenset(e.id for e in assigned)
        if key in seen_global:
            continue
        seen_global.add(key)

        # Quand une journée mélange ESH et HGG, Maths et Anglais sont partagés entre le
        # triplet "vue ESH" et le triplet "vue HGG" au même horaire (seule la 3e matière
        # change) — les deux ne sont pas 2 ressources indépendantes, mais 2 complétions
        # possibles des MÊMES créneaux Maths/Anglais. Préréserver l'un des deux marque donc
        # Maths/Anglais PRERESERVEE, ce qui rendrait l'AUTRE faussement "Préréservé" en
        # entier si on se contentait de tester "au moins un créneau PRERESERVEE" : son
        # propre créneau (ESH ou HGG) resterait pourtant réellement libre. On distingue donc
        # 3 cas : entièrement LIBRE, entièrement PRERESERVEE (c'est CE triplet qui a été
        # préréservé), ou mélange (INDISPONIBLE — bloqué par le triplet jumeau, mais pas
        # préréservé lui-même — ni "Préréserver" ni "Libérer" n'ont de sens dessus).
        statuts = {e.statut for e in assigned}
        details = _details_epreuves(assigned)
        manques: List[str] = []
        if statuts == {"LIBRE"}:
            type_slot = "LIBRE"
            motif = (
                f"Triplet complet et libre : les {len(assigned)} épreuves sont disponibles. "
                "Il peut être choisi par un candidat, ou préréservé pour le mettre de côté."
            )
            if choisir_epreuves(groupe, ("LIBRE",), epreuve_publiable) is None:
                manques = [
                    f"{e.matiere} {str(e.heure_debut)[:5]} : {', '.join(manques_publication(e))}"
                    for e in sorted(assigned, key=lambda x: x.heure_debut)
                    if manques_publication(e)
                ]
                motif = (
                    "Triplet libre mais invisible des candidats : il manque une salle, un examinateur, "
                    "un surveillant ou une planche (si elle est obligatoire pour la matière). "
                    "L'admin peut tout de même y inscrire un candidat."
                )
        elif statuts == {"PRERESERVEE"}:
            type_slot = "PRERESERVEE"
            motif = (
                f"Triplet préréservé : les {len(assigned)} épreuves sont mises de côté sans candidat. "
                "Aucun candidat ne peut le choisir tant qu'il n'est pas libéré (bouton « Libérer »)."
            )
        else:
            type_slot = "INDISPONIBLE"
            matieres_bloquantes = sorted({e.matiere for e in assigned if e.statut == "PRERESERVEE"})
            # Une matière EXCLUSIVE (ESH/HGG) ne peut par construction jamais être partagée
            # entre profils (voir _partition_par_profil) : si elle apparaît ici, le blocage
            # vient d'une AUTRE rotation du même groupe qui réutilise la même salle/épreuve à
            # un autre horaire (souvent parce que cette matière a moins de créneaux/salles que
            # les autres ce jour-là) — pas du partage ESH/HGG habituel (Maths/Anglais communs).
            if any(m.upper() in ("ESH", "HGG") for m in matieres_bloquantes):
                raison = (
                    "via une autre rotation qui réutilise la même salle à un autre horaire — "
                    "probablement pas assez de créneaux/salles pour cette matière ce jour-là "
                    "par rapport aux autres"
                )
            else:
                raison = (
                    "via le triplet jumeau à cette heure (créneau partagé entre profils ESH/HGG)"
                )
            matieres_libres = sorted({e.matiere for e in assigned if e.statut == "LIBRE"})
            motif = (
                f"Triplet indisponible : {', '.join(matieres_bloquantes)} déjà "
                f"préréservé{'e' if len(matieres_bloquantes) == 1 else 's'} {raison}. "
                f"{', '.join(matieres_libres)} {'restent libres' if len(matieres_libres) > 1 else 'reste libre'} "
                "mais ce triplet-ci n'est plus complétable tel quel ; il n'a pas été préréservé lui-même "
                "(ni « Préréserver » ni « Libérer » ne s'appliquent ici — libérez le triplet qui détient la préréservation)."
            )
            # Cas fréquent d'erreur de saisie : la matière est bien dédoublée (2 épreuves en
            # parallèle) mais les 2 épreuves ont la même salle d'examen — _partition_par_profil
            # les compte alors pour UNE seule place partagée. On le signale explicitement, avec
            # la salle à changer, plutôt que de laisser croire à un vrai manque de créneaux.
            for e in assigned:
                if e.statut != "PRERESERVEE":
                    continue
                autres = [s for s in groupe.cases.get((e.matiere, e.heure_debut), []) if s.id != e.id]
                if autres and all(s.salle_id is None or s.salle_id == e.salle_id for s in autres):
                    salle = f"salle {e.salle.intitule}" if e.salle else "aucune salle assignée"
                    details.append(
                        f"✗ {e.matiere} {str(e.heure_debut)[:5]} : les {len(autres) + 1} épreuves parallèles "
                        f"sont dans la même salle ({salle}) — elles ne comptent que pour une seule place. "
                        "Attribuez une autre salle d'examen à l'une d'elles pour la rendre indépendante."
                    )
        epreuves_out = sorted([
            TripletEpreuveOut(
                id=e.id,
                matiere=e.matiere,
                heure_debut=str(e.heure_debut)[:5],
                heure_fin=str(e.heure_fin)[:5], preparation_minutes=e.preparation_minutes,
                statut=e.statut,
            )
            for e in assigned
        ], key=lambda x: x.heure_debut)

        result.append(TripletOut(
            date=date,
            heure_debut=str(groupe.heure_ref)[:5],
            epreuves=epreuves_out,
            type_slot=type_slot,
            motif=motif,
            details=details,
            cle=groupe.cle,
            numero=groupe.numero,
            manques_publication=manques,
        ))
    return result


def _triplets_attribues(planning_id: int, db: Session) -> list:
    """
    Reconstruit les triplets déjà ATTRIBUES à partir des vraies inscriptions (Inscription +
    InscriptionEpreuve) plutôt que de les redeviner via la formule de rotation — seule
    source fiable en présence de dédoublement (la formule de rotation seule ne peut pas
    savoir quelle salle parallèle appartient à quel candidat).

    Une épreuve ATTRIBUEE (candidat_id renseigné) sans InscriptionEpreuve correspondante —
    forcément affectée individuellement, hors du flux normal d'inscription — ressort seule,
    en INCOMPLET, plutôt que d'être associée à 2 autres épreuves au hasard.
    """
    result = []
    inscriptions = (
        db.query(Inscription)
        .join(Candidat, Inscription.candidat_id == Candidat.id)
        .filter(Candidat.planning_id == planning_id, Inscription.statut == "ACTIVE")
        .all()
    )
    covered_epreuve_ids: set = set()
    for insc in inscriptions:
        eps = epreuves_valides(insc)
        if not eps:
            continue
        covered_epreuve_ids.update(e.id for e in eps)
        eps_sorted = sorted(eps, key=lambda e: e.heure_debut)
        dj = db.get(DemiJournee, eps_sorted[0].demi_journee_id)
        nums = {e.triplet_num for e in eps_sorted}
        result.append(TripletOut(
            numero=nums.pop() if len(nums) == 1 else None,
            date=dj.date,
            heure_debut=str(eps_sorted[0].heure_debut)[:5],
            epreuves=[
                TripletEpreuveOut(id=e.id, matiere=e.matiere, heure_debut=str(e.heure_debut)[:5], heure_fin=str(e.heure_fin)[:5], preparation_minutes=e.preparation_minutes, statut=e.statut)
                for e in eps_sorted
            ],
            type_slot="ATTRIBUEE",
            candidat_id=insc.candidat_id,
            candidat_nom=insc.candidat.nom,
            candidat_prenom=insc.candidat.prenom,
            motif=(
                f"Triplet attribué à {insc.candidat.nom} {insc.candidat.prenom} (inscription active) : "
                f"{'les ' + str(len(eps_sorted)) + ' épreuves lui sont réservées' if len(eps_sorted) > 1 else 'l’épreuve lui est réservée'}. "
                "Pour le rendre disponible, désinscrivez le candidat depuis sa fiche."
            ),
            details=_details_epreuves(eps_sorted),
        ))

    # Épreuves attribuées hors de toute inscription active (affectation individuelle) —
    # affichées une par une en INCOMPLET plutôt que groupées au hasard avec 2 autres.
    djs = db.query(DemiJournee).filter_by(planning_id=planning_id).all()
    dj_by_id = {dj.id: dj for dj in djs}
    if not dj_by_id:
        return result
    orphelines_q = db.query(Epreuve).filter(
        Epreuve.demi_journee_id.in_(list(dj_by_id.keys())),
        Epreuve.candidat_id.isnot(None),
    )
    if covered_epreuve_ids:
        orphelines_q = orphelines_q.filter(~Epreuve.id.in_(covered_epreuve_ids))
    orphelines = orphelines_q.all()
    for e in orphelines:
        dj = dj_by_id.get(e.demi_journee_id)
        if not dj:
            continue
        candidat_label = (
            f"{e.candidat.nom} {e.candidat.prenom}".strip() if e.candidat else "un candidat"
        )
        result.append(TripletOut(
            date=dj.date,
            heure_debut=str(e.heure_debut)[:5],
            epreuves=[TripletEpreuveOut(id=e.id, matiere=e.matiere, heure_debut=str(e.heure_debut)[:5], heure_fin=str(e.heure_fin)[:5], preparation_minutes=e.preparation_minutes, statut=e.statut)],
            type_slot="INCOMPLET",
            candidat_id=e.candidat_id,
            candidat_nom=e.candidat.nom if e.candidat else None,
            candidat_prenom=e.candidat.prenom if e.candidat else None,
            motif=(
                f"Épreuve de {e.matiere} attribuée individuellement à {candidat_label}, "
                "en dehors du flux d'inscription normal (pas de triplet complet enregistré) — "
                "seule cette épreuve est rattachée, les 2 autres du triplet n'ont pas pu être retrouvées."
            ),
            details=_details_epreuves([e]),
        ))
    return result


def _partition_par_profil(all_epreuves: list) -> tuple:
    """
    Répartit les épreuves d'une journée mixte ESH/HGG en 2 groupes indépendants (vue ESH,
    vue HGG). ESH et HGG vont chacune exclusivement dans leur groupe. Les matières
    COMMUNES aux deux profils (Maths, Anglais...) sont réparties une par une entre les 2
    groupes quand plusieurs épreuves parallèles existent à la même heure ET ont chacune une
    salle PHYSIQUE explicitement différente assignée : chaque profil obtient alors sa
    propre salle plutôt que de forcer les deux vues à se disputer la même.

    Si les épreuves parallèles partagent la MÊME salle (ou n'en ont pas encore) — impossible
    de garantir qu'il s'agit réellement de 2 ressources distinctes —, les deux groupes se
    rabattent sur un partage comme s'il n'y avait qu'une seule salle : proposer 2 places
    indépendantes pour ce qui pourrait être la même pièce physique permettrait de préréserver
    "en même temps" 2 candidats dans une seule salle.
    """
    esh_groupe: list = []
    hgg_groupe: list = []
    partage: dict = defaultdict(list)
    for e in all_epreuves:
        m = e.matiere.upper()
        if m == "ESH":
            esh_groupe.append(e)
        elif m == "HGG":
            hgg_groupe.append(e)
        else:
            partage[(e.matiere, e.heure_debut)].append(e)

    for eps in partage.values():
        eps_sorted = sorted(eps, key=lambda e: e.id)
        # Une seule épreuve retenue par salle physique distincte (salle_id non nul) — les
        # doublons partageant déjà une salle retenue, ou sans salle assignée, n'en font pas
        # partie : on ne peut pas prouver qu'ils représentent une pièce différente.
        par_salle: dict = {}
        for e in eps_sorted:
            if e.salle_id is not None and e.salle_id not in par_salle:
                par_salle[e.salle_id] = e
        distinctes = list(par_salle.values())

        if len(distinctes) >= 2:
            esh_groupe.append(distinctes[0])
            hgg_groupe.append(distinctes[1])
            # Dédoublement à >2 salles vraiment distinctes (rare) : le surplus reste
            # partagé entre les 2 vues plutôt que d'inventer une 3e vue.
            for extra in distinctes[2:]:
                esh_groupe.append(extra)
                hgg_groupe.append(extra)
        else:
            esh_groupe.extend(eps_sorted)
            hgg_groupe.extend(eps_sorted)

    return esh_groupe, hgg_groupe


def _triplets_inscription(all_epreuves: list, date, seen_global: set) -> list:
    """
    Triplets proposés à l'inscription par l'admin, sur une journée sans matrice : ceux que
    admin_inscrire accepte pour chaque profil, quelle que soit la salle en parallèle.

    Ne pas passer par _partition_par_profil ici : elle réserve la 1re salle de Maths/Anglais
    à la vue ESH et la 2e à la vue HGG, alors que les inscriptions prennent la première salle
    libre. Un candidat HGG placé dans la 1re salle faisait donc disparaître le créneau des
    candidats ESH (plus de bouton « Inscrire », ex. après une désinscription) alors que la
    2e salle était libre.
    """
    matieres = {e.matiere.upper() for e in all_epreuves}
    profils = [p for p in ("ESH", "HGG") if p in matieres] or [""]
    result = []
    for profil in profils:
        exclue = _PROFIL_EXCLUSION_ADMIN.get(profil)
        proposes = _triplets_depuis_groupes(
            groupes_pour_profil(all_epreuves, profil, exclue, ecart_historique=True), date, seen_global
        )
        # Le portail candidat compose ses triplets avec un autre écart entre les passages : un
        # créneau pris sur le portail puis libéré peut ne former un triplet que de cette façon.
        # Ajouté seulement aux heures de départ sans autre proposition.
        heures = {t.heure_debut for t in proposes}
        proposes += [
            t for t in _triplets_depuis_groupes(
                groupes_pour_profil(all_epreuves, profil, exclue), date, set(seen_global)
            )
            if t.type_slot == "LIBRE" and t.heure_debut not in heures
        ]
        result.extend(proposes)
    return result


@router.get("/{planning_id}/triplets", response_model=List[TripletOut])
def get_triplets_admin(planning_id: int, tous: bool = False, date: Optional[Date] = None, db: Session = Depends(get_db)):
    """
    Retourne les triplets du planning (admin : sans cutoff de date).

    Par défaut (tous=False), seuls les triplets disponibles (LIBRE/PRERESERVEE) — c'est
    ce que consomment les écrans d'inscription, qui ne doivent proposer que des places
    libres. Avec tous=True, ajoute aussi les triplets déjà ATTRIBUES (reconstruits à partir
    des vraies inscriptions, pas devinés) et les épreuves attribuées individuellement hors
    inscription (INCOMPLET) et les rotations qui ne peuvent pas former un triplet complet
    (INCOMPLET, avec la raison matière par matière) — pour la Vue triplets qui doit montrer
    l'état réel de chaque triplet.

    Si la journée contient ESH et HGG, génère des triplets séparés par profil
    (sans combiner les deux) pour correspondre à ce que voit chaque candidat.

    `date` : limite le calcul à cette journée (écran Compactage, qui n'affiche qu'un jour :
    calculer tout le planning à chaque changement de date coûtait ~60 Mo par appel).
    """
    q_djs = db.query(DemiJournee).filter_by(planning_id=planning_id)
    if date is not None:
        q_djs = q_djs.filter(DemiJournee.date == date)
    djs = q_djs.order_by(DemiJournee.date, DemiJournee.heure_debut).all()

    djs_by_date: dict = defaultdict(list)
    for dj in djs:
        djs_by_date[dj.date].append(dj)

    result = []
    for date in sorted(djs_by_date.keys()):
        djs_of_day = djs_by_date[date]
        dj_ids = [dj.id for dj in djs_of_day]

        all_epreuves_raw = (
            db.query(Epreuve)
            .filter(Epreuve.demi_journee_id.in_(dj_ids))
            .order_by(Epreuve.heure_debut, Epreuve.matiere)
            .all()
        )
        if not all_epreuves_raw:
            continue

        matieres_upper = {e.matiere.upper() for e in all_epreuves_raw}
        has_esh = "ESH" in matieres_upper
        has_hgg = "HGG" in matieres_upper

        seen_global: set = set()

        if any(e.triplet_num is not None for e in all_epreuves_raw):
            # Journée issue d'une journée type : les triplets de sa matrice. Un triplet qui
            # mêle ESH et HGG (bloc commun aux deux profils) est montré dans chacune des deux
            # vues, comme le voit chaque candidat.
            groupes = []
            for g in groupes_du_jour(all_epreuves_raw, ecart_historique=True):
                if {"ESH", "HGG"} <= g.matieres_upper():
                    groupes += [g.sans_matiere("HGG"), g.sans_matiere("ESH")]
                else:
                    groupes.append(g)
            result.extend(_triplets_depuis_groupes(groupes, date, seen_global, inclure_incomplets=tous))
        elif not tous:
            result.extend(_triplets_inscription(all_epreuves_raw, date, seen_global))
        elif has_esh and has_hgg:
            # Générer deux groupes séparés : un pour les candidats ESH, un pour HGG — en
            # répartissant les salles parallèles des matières communes entre les deux
            # quand elles existent (voir _partition_par_profil).
            esh_groupe, hgg_groupe = _partition_par_profil(all_epreuves_raw)
            result.extend(_triplets_pour_groupe(esh_groupe, date, seen_global, inclure_incomplets=tous))
            result.extend(_triplets_pour_groupe(hgg_groupe, date, seen_global, inclure_incomplets=tous))
        else:
            result.extend(_triplets_pour_groupe(all_epreuves_raw, date, seen_global, inclure_incomplets=tous))

    if tous:
        result.extend(_triplets_attribues(planning_id, db))

    return result


class TripletEpreuveIdsIn(BaseModel):
    epreuve_ids: List[int]


def _load_triplet_epreuves(planning_id: int, epreuve_ids: List[int], db: Session) -> List[Epreuve]:
    if not epreuve_ids:
        raise HTTPException(status_code=400, detail="Aucune épreuve fournie")
    eps = db.query(Epreuve).filter(Epreuve.id.in_(epreuve_ids)).all()
    if len(eps) != len(set(epreuve_ids)):
        raise HTTPException(status_code=404, detail="Une ou plusieurs épreuves introuvables")
    # Demi-journées lues en une requête (préréservation groupée : des dizaines d'épreuves)
    planning_de = dict(
        db.query(DemiJournee.id, DemiJournee.planning_id)
        .filter(DemiJournee.id.in_({e.demi_journee_id for e in eps}))
        .all()
    )
    for e in eps:
        if planning_de.get(e.demi_journee_id) != planning_id:
            raise HTTPException(status_code=403, detail=f"Épreuve {e.id} n'appartient pas à ce planning")
    return eps


@router.post("/{planning_id}/triplets/prereserver")
def prereserver_triplet(planning_id: int, body: TripletEpreuveIdsIn, db: Session = Depends(get_db)):
    """
    Marque un triplet LIBRE comme PRERESERVEE, sans lui assigner de candidat — pour le
    réserver (ex. en vue d'un candidat précis) sans le laisser réattribuable librement.
    """
    eps = _load_triplet_epreuves(planning_id, body.epreuve_ids, db)
    non_libres = [e for e in eps if e.statut != "LIBRE"]
    if non_libres:
        raise HTTPException(
            status_code=409,
            detail=f"Épreuve(s) non LIBRE : {', '.join(f'{e.matiere} ({e.statut})' for e in non_libres)}",
        )
    for e in eps:
        e.statut = "PRERESERVEE"
    db.commit()
    return {"updated": len(eps), "statut": "PRERESERVEE"}


@router.post("/{planning_id}/triplets/liberer")
def liberer_triplet(planning_id: int, body: TripletEpreuveIdsIn, db: Session = Depends(get_db)):
    """Repasse un triplet PRERESERVEE en LIBRE (annule la pré-réservation)."""
    eps = _load_triplet_epreuves(planning_id, body.epreuve_ids, db)
    non_prereservees = [e for e in eps if e.statut != "PRERESERVEE"]
    if non_prereservees:
        raise HTTPException(
            status_code=409,
            detail=f"Épreuve(s) non PRERESERVEE : {', '.join(f'{e.matiere} ({e.statut})' for e in non_prereservees)}",
        )
    for e in eps:
        e.statut = "LIBRE"
    db.commit()
    return {"updated": len(eps), "statut": "LIBRE"}


class OuvrirJourneeIn(BaseModel):
    date: Date


@router.post("/{planning_id}/journee/ouvrir")
def ouvrir_journee(planning_id: int, body: OuvrirJourneeIn, db: Session = Depends(get_db)):
    """
    Ouvre aux inscriptions une journée préréservée : toutes ses épreuves PRERESERVEE sans
    candidat repassent LIBRE d'un coup. Triplet par triplet, une journée mixte ESH/HGG ne
    s'ouvrait pas entièrement : libérer un triplet rendait son jumeau INDISPONIBLE.
    `non_visibles` : épreuves ouvertes auxquelles il manque une affectation pour être proposées.
    """
    eps = (
        db.query(Epreuve)
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(
            DemiJournee.planning_id == planning_id, DemiJournee.date == body.date,
            Epreuve.statut == "PRERESERVEE", Epreuve.candidat_id.is_(None),
        )
        .all()
    )
    for e in eps:
        e.statut = "LIBRE"
    non_visibles = sum(1 for e in eps if not epreuve_publiable(e))
    db.commit()
    return {"ouvertes": len(eps), "non_visibles": non_visibles}


@router.get("/{planning_id}/journee", response_model=List[JourneeInscritItem])
def get_inscrits_journee(
    planning_id: int,
    date: Optional[Date] = Query(default=None),
    db: Session = Depends(get_db),
):
    """
    Retourne les candidats inscrits pour une journée donnée.
    Sans date : retourne tous les candidats inscrits du planning (toutes dates).
    """
    q = db.query(DemiJournee).filter_by(planning_id=planning_id)
    if date:
        q = q.filter(DemiJournee.date == date)
    djs = q.all()
    dj_ids = [dj.id for dj in djs]
    if not dj_ids:
        return []

    epreuves = (
        db.query(Epreuve)
        .filter(
            Epreuve.demi_journee_id.in_(dj_ids),
            Epreuve.statut.in_(["ATTRIBUEE", "ABSENT"]),
            Epreuve.candidat_id.isnot(None),
        )
        .order_by(Epreuve.heure_debut, Epreuve.matiere)
        .all()
    )

    by_candidat: dict = defaultdict(list)
    for e in epreuves:
        by_candidat[e.candidat_id].append(e)

    result = []
    for cid, eps in by_candidat.items():
        c = db.get(Candidat, cid)
        if not c:
            continue
        insc = _get_active_inscription(cid, db)
        eps_out = sorted([
            TripletEpreuveOut(
                id=e.id,
                matiere=e.matiere,
                heure_debut=str(e.heure_debut)[:5],
                heure_fin=str(e.heure_fin)[:5], preparation_minutes=e.preparation_minutes,
                statut=e.statut,
            )
            for e in eps
        ], key=lambda x: x.heure_debut)
        result.append(JourneeInscritItem(
            candidat_id=cid,
            candidat_nom=c.nom,
            candidat_prenom=c.prenom,
            candidat_code=c.code_candidat,
            candidat_profil=c.profil,
            candidat_classe=getattr(c, "classe", None),
            inscription_id=insc.id if insc else 0,
            epreuves=eps_out,
        ))

    result.sort(key=lambda x: x.epreuves[0].heure_debut if x.epreuves else "")
    return result


@router.get("/{planning_id}/liste-attente", response_model=List[ListeAttenteAdminItem])
def list_liste_attente_admin(planning_id: int, db: Session = Depends(get_db)):
    """
    Retourne tous les candidats en liste d'attente pour ce planning,
    avec les dates pour lesquelles ils ont indiqué des disponibilités.
    """
    from app.api.portal import _profil_effectif  # import local, comme _matiere_exclue
    # Les candidats déjà inscrits (inscription ACTIVE) sont exclus : ils ne sont plus en
    # attente. Protège aussi contre les entrées restées en base avant que l'inscription
    # depuis le portail ne vide la liste d'attente du candidat.
    inscrits = (
        db.query(Inscription.candidat_id)
        .join(Candidat, Inscription.candidat_id == Candidat.id)
        .filter(Candidat.planning_id == planning_id, Inscription.statut == "ACTIVE")
    )
    rows = (
        db.query(ListeAttente)
        .join(Candidat, ListeAttente.candidat_id == Candidat.id)
        .filter(Candidat.planning_id == planning_id, ~ListeAttente.candidat_id.in_(inscrits))
        .order_by(Candidat.nom, Candidat.prenom, ListeAttente.date)
        .all()
    )

    # Group by candidat
    by_candidat: dict = defaultdict(list)
    candidats_map: dict = {}
    for la in rows:
        by_candidat[la.candidat_id].append(la)
        if la.candidat_id not in candidats_map:
            candidats_map[la.candidat_id] = la.candidat

    result = []
    for cid, las in by_candidat.items():
        c = candidats_map[cid]
        dates = [ListeAttenteAdminDate(date=la.date, created_at=la.created_at) for la in las]
        dates.sort(key=lambda x: x.date)
        premier = min(la.created_at for la in las)
        result.append(ListeAttenteAdminItem(
            id=cid,
            nom=c.nom,
            prenom=c.prenom,
            email=c.email,
            code_candidat=c.code_candidat,
            civilite=c.civilite,
            # Profil effectif (profil, sinon déduit de la classe « … et HGG / ESH ») : le profil
            # est souvent vide à l'import, et l'écran Liste d'attente filtre les triplets
            # proposés dessus — sans ce repli, un candidat HGG se voyait proposer de l'ESH.
            profil=_profil_effectif(c) or None,
            handicape=c.handicape,
            dates=dates,
            premier_enregistrement=premier,
        ))

    result.sort(key=lambda x: x.premier_enregistrement)
    return result


class PrevenirListeAttenteIn(BaseModel):
    candidat_id: int
    date: Date


@router.post("/{planning_id}/liste-attente/prevenir")
def prevenir_liste_attente(
    planning_id: int, body: PrevenirListeAttenteIn, background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
):
    """
    Prévient par email (Message-type PLACE_LIBEREE) un candidat en liste d'attente qu'une
    place s'est libérée sur une de ses journées. Déclenché par l'admin — jamais automatique —
    pour garder la main sur l'ordre de la file. La place n'est pas réservée pour autant :
    le candidat doit s'inscrire lui-même sur le portail.
    """
    from app.services.email import SITE_URL, build_from_template, date_fr, email_configure, send_email

    c = db.get(Candidat, body.candidat_id)
    if not c or c.planning_id != planning_id:
        raise HTTPException(status_code=404, detail="Candidat introuvable dans ce planning")
    if not db.query(ListeAttente).filter_by(candidat_id=c.id, date=body.date).first():
        raise HTTPException(status_code=409, detail="Ce candidat n'est pas en liste d'attente pour cette journée")
    if _get_active_inscription(c.id, db):
        raise HTTPException(status_code=409, detail="Ce candidat est déjà inscrit à un triplet")
    if not c.email:
        raise HTTPException(status_code=422, detail="Ce candidat n'a pas d'adresse email")
    if not email_configure():
        raise HTTPException(status_code=503, detail="L'envoi d'emails n'est pas configuré sur le serveur")
    message = build_from_template(db, "PLACE_LIBEREE", {
        "prenom": c.prenom, "nom": c.nom, "date": date_fr(body.date),
        "url": f"{SITE_URL.rstrip('/')}/candidat",
    })
    if not message:
        raise HTTPException(status_code=500, detail="Modèle d'email « PLACE_LIBEREE » introuvable (Paramétrages)")
    background_tasks.add_task(send_email, c.email, *message)
    return {"email": c.email}


def _preparer_convocation(c: Candidat, epreuves: list, db: Session):
    """Convocation (Message-type CONVOCATION) si l'option du planning est cochée, sinon None."""
    from app.services.email import preparer_convocation

    planning = db.get(Planning, c.planning_id)
    if planning is None or not planning.envoyer_convocations:
        return None
    return preparer_convocation(db, c, epreuves)


def _programmer_convocation(email, background_tasks: BackgroundTasks):
    from app.services.email import send_email

    if email:
        background_tasks.add_task(send_email, *email)
    return email[0] if email else None


@router.post("/candidat/{candidat_id}/inscrire")
def admin_inscrire(
    candidat_id: int,
    body: InscrireIn,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
):
    """
    Inscrit un candidat à un triplet (admin, sans restriction de date ni statut planning).
    Si déjà inscrit : swap atomique (annule l'ancienne inscription → LIBRE, crée la nouvelle).
    """
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat not found")

    djs = (
        db.query(DemiJournee)
        .filter_by(planning_id=c.planning_id)
        .filter(DemiJournee.date == body.date)
        .all()
    )
    dj_ids = [dj.id for dj in djs]
    if not dj_ids:
        raise HTTPException(status_code=404, detail="Aucune épreuve pour cette date")

    all_epreuves_raw = (
        db.query(Epreuve)
        .filter(Epreuve.demi_journee_id.in_(dj_ids))
        .order_by(Epreuve.heure_debut, Epreuve.matiere)
        .all()
    )

    # Appliquer le même filtrage profil que get_triplets_admin
    profil_upper = ""
    if c.profil:
        profil_upper = c.profil.strip().upper()
    elif c.classe:
        cl = c.classe.upper()
        if "ESH" in cl:
            profil_upper = "ESH"
        elif "HGG" in cl:
            profil_upper = "HGG"
    matiere_exclue = _PROFIL_EXCLUSION_ADMIN.get(profil_upper)
    all_epreuves_day = (
        [e for e in all_epreuves_raw if e.matiere.upper() != matiere_exclue]
        if matiere_exclue else all_epreuves_raw
    )

    disponibles = ("LIBRE", "PRERESERVEE")
    if body.epreuve_ids:
        ids = set(body.epreuve_ids)
        epreuves_a_attribuer = [e for e in all_epreuves_day if e.id in ids]
        if len(epreuves_a_attribuer) != len(ids):
            raise HTTPException(status_code=404, detail="Épreuve introuvable pour ce candidat à cette date")
        for e in epreuves_a_attribuer:
            if e.statut not in disponibles:
                raise HTTPException(
                    status_code=409,
                    detail=f"Créneau indisponible pour {e.matiere} à {str(e.heure_debut)[:5]}",
                )
    else:
        heure_debut_t = _parse_time(body.heure_debut)
        groupe = next((g for g in groupes_pour_profil(all_epreuves_raw, profil_upper, matiere_exclue, ecart_historique=True)
                       if g.heure_ref == heure_debut_t), None)
        if groupe is None:
            raise HTTPException(status_code=400, detail="Créneau de départ invalide")
        epreuves_a_attribuer = []
        for (matiere, heure), eps in groupe.cases.items():
            epreuve = next((e for e in eps if e.statut in disponibles), None)
            if epreuve is None:
                raise HTTPException(
                    status_code=409,
                    detail=f"Créneau indisponible pour {matiere} à {str(heure)[:5]}",
                )
            epreuves_a_attribuer.append(epreuve)

    # Annuler l'inscription précédente si existante
    ancienne = _get_active_inscription(candidat_id, db)
    if ancienne:
        _cancel_inscription(ancienne, "LIBRE", db)

    nouvelle = Inscription(candidat_id=candidat_id, statut="ACTIVE")
    db.add(nouvelle)
    db.flush()

    for e in epreuves_a_attribuer:
        e.candidat_id = candidat_id
        e.statut = "ATTRIBUEE"
        db.add(InscriptionEpreuve(inscription_id=nouvelle.id, epreuve_id=e.id))

    # Supprimer les entrées de liste d'attente du candidat
    db.query(ListeAttente).filter_by(candidat_id=candidat_id).delete()

    c.statut = "INSCRIT"
    email_convocation = _preparer_convocation(c, epreuves_a_attribuer, db)
    db.commit()
    return {
        "candidat_id": candidat_id, "inscription_id": nouvelle.id, "statut": "ACTIVE",
        "convocation_envoyee_a": _programmer_convocation(email_convocation, background_tasks),
    }


def _desinscrire(candidat_id: int, nouveau_statut: str, background_tasks: BackgroundTasks, db: Session) -> dict:
    """
    Annule l'inscription active du candidat (épreuves → `nouveau_statut`) et lui envoie
    l'email de confirmation (Message-type DESINSCRIPTION) en tâche de fond.
    """
    from app.services.email import preparer_desinscription, send_email

    insc = _get_active_inscription(candidat_id, db)
    if not insc:
        raise HTTPException(status_code=404, detail="Aucune inscription active")
    c = db.get(Candidat, candidat_id)
    email_desinscription = preparer_desinscription(db, c, epreuves_valides(insc))
    _cancel_inscription(insc, nouveau_statut, db)
    c.statut = "IMPORTE"
    db.commit()
    if email_desinscription:
        background_tasks.add_task(send_email, *email_desinscription)
    return {
        "candidat_id": candidat_id, "statut": "ANNULEE", "epreuves_statut": nouveau_statut,
        "email": email_desinscription[0] if email_desinscription else None,
    }


@router.post("/candidat/{candidat_id}/desinscrire")
def admin_desinscrire(candidat_id: int, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    """Désinscrit un candidat → épreuves LIBRE. Envoie Message-type Désinscription."""
    return _desinscrire(candidat_id, "LIBRE", background_tasks, db)


@router.post("/candidat/{candidat_id}/desinscrire-prereserver")
def admin_desinscrire_prereserver(candidat_id: int, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    """Désinscrit un candidat et préréserve les créneaux → épreuves PRERESERVEE. Envoie Message-type Désinscription."""
    return _desinscrire(candidat_id, "PRERESERVEE", background_tasks, db)


@router.get("/{planning_id}/epreuves-disponibles", response_model=List[EpreuveDisponibleOut])
def get_epreuves_disponibles(
    planning_id: int,
    date: Optional[Date] = Query(default=None),
    db: Session = Depends(get_db),
):
    """
    Retourne toutes les épreuves LIBRE ou PRERESERVEE d'un planning,
    filtrées par date si fournie. Permet l'assignation libre hors rotation N².
    """
    q = (
        db.query(Epreuve, DemiJournee)
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(
            DemiJournee.planning_id == planning_id,
            Epreuve.statut.in_(["LIBRE", "PRERESERVEE"]),
        )
    )
    if date:
        q = q.filter(DemiJournee.date == date)
    q = q.order_by(DemiJournee.date, Epreuve.matiere, Epreuve.heure_debut)

    return [
        EpreuveDisponibleOut(
            id=ep.id,
            date=dj.date,
            demi_journee_type=dj.type,
            matiere=ep.matiere,
            heure_debut=str(ep.heure_debut)[:5],
            heure_fin=str(ep.heure_fin)[:5],
            statut=ep.statut,
            preparation_minutes=ep.preparation_minutes,
        )
        for ep, dj in q.all()
    ]


@router.post("/candidat/{candidat_id}/inscrire-direct")
def admin_inscrire_direct(
    candidat_id: int,
    body: InscrireDirectIn,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
):
    """
    Inscrit un candidat à un ensemble d'épreuves quelconques (liberté totale).
    Aucune contrainte de rotation N² : l'admin choisit exactement quelles épreuves attribuer.
    Si déjà inscrit : swap atomique (annule l'ancienne → LIBRE, crée la nouvelle).
    """
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat not found")

    if not body.epreuve_ids:
        raise HTTPException(status_code=400, detail="Aucune épreuve sélectionnée")

    # Charger et valider les épreuves
    epreuves_a_attribuer = []
    for ep_id in body.epreuve_ids:
        ep = db.get(Epreuve, ep_id)
        if not ep:
            raise HTTPException(status_code=404, detail=f"Épreuve {ep_id} introuvable")
        dj = db.get(DemiJournee, ep.demi_journee_id)
        if dj.planning_id != c.planning_id:
            raise HTTPException(status_code=403, detail=f"Épreuve {ep_id} n'appartient pas au planning du candidat")
        if ep.statut not in ("LIBRE", "PRERESERVEE", "ABSENT"):
            raise HTTPException(status_code=409, detail=f"Épreuve {ep_id} ({ep.matiere} {str(ep.heure_debut)[:5]}) n'est pas disponible (statut: {ep.statut})")
        epreuves_a_attribuer.append(ep)

    # Annuler l'inscription précédente si existante
    ancienne = _get_active_inscription(candidat_id, db)
    if ancienne:
        _cancel_inscription(ancienne, "LIBRE", db)

    nouvelle = Inscription(candidat_id=candidat_id, statut="ACTIVE")
    db.add(nouvelle)
    db.flush()

    for ep in epreuves_a_attribuer:
        ep.candidat_id = candidat_id
        ep.statut = "ATTRIBUEE"
        db.add(InscriptionEpreuve(inscription_id=nouvelle.id, epreuve_id=ep.id))

    db.query(ListeAttente).filter_by(candidat_id=candidat_id).delete()
    c.statut = "INSCRIT"
    email_convocation = _preparer_convocation(c, epreuves_a_attribuer, db)
    db.commit()
    return {
        "candidat_id": candidat_id, "inscription_id": nouvelle.id, "statut": "ACTIVE",
        "nb_epreuves": len(epreuves_a_attribuer),
        "convocation_envoyee_a": _programmer_convocation(email_convocation, background_tasks),
    }


@router.post("/candidat/{candidat_id}/casser-triplet")
def admin_casser_triplet(candidat_id: int, db: Session = Depends(get_db)):
    """
    Casse le triplet : dissolution de l'inscription, chaque épreuve retourne à LIBRE
    pour permettre une affectation individuelle.
    """
    insc = _get_active_inscription(candidat_id, db)
    if not insc:
        raise HTTPException(status_code=404, detail="Aucune inscription active")
    _cancel_inscription(insc, "LIBRE", db)
    c = db.get(Candidat, candidat_id)
    c.statut = "IMPORTE"
    db.commit()
    return {"candidat_id": candidat_id, "statut": "ANNULEE", "epreuves_statut": "LIBRE"}


@router.post("/candidat/{candidat_id}/epreuve/{epreuve_id}/marquer-absent")
def admin_marquer_absent(candidat_id: int, epreuve_id: int, db: Session = Depends(get_db)):
    """
    Marque une épreuve individuelle comme ABSENT.
    L'inscription reste active, les autres épreuves du triplet restent ATTRIBUEE.
    La salle libérée devient réaffectable via inscrire-direct.
    """
    ep = db.get(Epreuve, epreuve_id)
    if not ep:
        raise HTTPException(status_code=404, detail="Épreuve introuvable")
    if ep.candidat_id != candidat_id:
        raise HTTPException(status_code=403, detail="Cette épreuve n'appartient pas à ce candidat")
    # Déjà absent (pointé entre-temps par le surveillant, clic répété) : rien à faire
    if ep.statut == "ABSENT":
        return {"epreuve_id": epreuve_id, "statut": "ABSENT"}
    if ep.statut != "ATTRIBUEE":
        raise HTTPException(status_code=400, detail=f"Statut actuel {ep.statut!r} — seule une épreuve ATTRIBUEE peut être marquée absente")
    ep.statut = "ABSENT"
    ep.presence_le = None
    db.commit()
    return {"epreuve_id": epreuve_id, "statut": "ABSENT"}


@router.delete("/candidat/{candidat_id}/epreuve/{epreuve_id}/marquer-absent")
def admin_annuler_absent(candidat_id: int, epreuve_id: int, db: Session = Depends(get_db)):
    """
    Annule le marquage d'absence : remet l'épreuve en ATTRIBUEE (candidat présent finalement).
    """
    ep = db.get(Epreuve, epreuve_id)
    if not ep:
        raise HTTPException(status_code=404, detail="Épreuve introuvable")
    if ep.candidat_id != candidat_id:
        raise HTTPException(status_code=403, detail="Cette épreuve n'appartient pas à ce candidat")
    # Absence déjà annulée (par le surveillant, clic répété) : rien à faire
    if ep.statut == "ATTRIBUEE":
        return {"epreuve_id": epreuve_id, "statut": "ATTRIBUEE"}
    if ep.statut != "ABSENT":
        raise HTTPException(status_code=400, detail=f"L'épreuve n'est pas en statut ABSENT (statut: {ep.statut!r})")
    ep.statut = "ATTRIBUEE"
    db.commit()
    return {"epreuve_id": epreuve_id, "statut": "ATTRIBUEE"}


# ── Cassage partiel d'un triplet + assignation directe d'une épreuve ──────────
#
# « Casser le triplet » libère les 3 épreuves d'un coup. Ici on agit épreuve par épreuve :
# retirer UNE épreuve en conservant les autres réservations du candidat, puis lui en
# assigner une autre, choisie parmi les créneaux réellement compatibles avec son emploi
# du temps (même journée, matière manquante, profil ESH/HGG, pas de chevauchement en
# tenant compte de la préparation et du temps de changement de salle).

def _plage_occupee(e) -> tuple:
    """(début de préparation, fin de passage) d'une épreuve, en minutes depuis minuit."""
    debut = e.heure_debut.hour * 60 + e.heure_debut.minute
    fin = e.heure_fin.hour * 60 + e.heure_fin.minute
    return debut - (e.preparation_minutes or 0), fin


def _conflit_horaire(e, autres: list) -> Optional[str]:
    """Motif du conflit entre l'épreuve e et les épreuves déjà réservées, ou None."""
    from app.api.portal import MARGIN_TRANSITION_MINUTES
    d1, f1 = _plage_occupee(e)
    for o in autres:
        d2, f2 = _plage_occupee(o)
        if d1 < f2 + MARGIN_TRANSITION_MINUTES and d2 < f1 + MARGIN_TRANSITION_MINUTES:
            return (
                f"chevauche {o.matiere} {str(o.heure_debut)[:5]}–{str(o.heure_fin)[:5]} "
                f"(préparation et {MARGIN_TRANSITION_MINUTES} min de changement de salle comprises)"
            )
    return None


def _matiere_exclue(c: Candidat) -> Optional[str]:
    from app.api.portal import _profil_effectif, _PROFIL_EXCLUSION
    return _PROFIL_EXCLUSION.get(_profil_effectif(c))


class CreneauCompatibleOut(BaseModel):
    id: int
    matiere: str
    heure_prepa: Optional[str] = None
    heure_debut: str
    heure_fin: str
    statut: str
    salle: Optional[str] = None
    compatible: bool
    motif: Optional[str] = None


class CreneauxCompatiblesOut(BaseModel):
    date: Optional[Date] = None
    matieres_reservees: List[str] = []
    matieres_manquantes: List[str] = []
    creneaux: List[CreneauCompatibleOut] = []


class RetirerEpreuveIn(BaseModel):
    # LIBRE = le créneau retourne à tous ; PRERESERVEE = mis de côté (ex. liste d'attente)
    liberer_en: str = "LIBRE"


@router.get("/candidat/{candidat_id}/creneaux-compatibles", response_model=CreneauxCompatiblesOut)
def get_creneaux_compatibles(
    candidat_id: int,
    date: Optional[Date] = Query(default=None),
    db: Session = Depends(get_db),
):
    """
    Créneaux libres ou préréservés que l'on peut assigner directement au candidat pour
    compléter son triplet. Journée = celle de son inscription (ou `date` s'il n'en a pas).
    Seules les matières qui lui manquent sont proposées ; chaque créneau indique s'il est
    compatible avec ses épreuves déjà réservées, et sinon pourquoi.
    """
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat introuvable")

    insc = _get_active_inscription(candidat_id, db)
    reservees = epreuves_valides(insc) if insc else []
    if reservees:
        date = db.get(DemiJournee, reservees[0].demi_journee_id).date
    if date is None:
        return CreneauxCompatiblesOut()

    djs = {dj.id: dj for dj in db.query(DemiJournee).filter_by(planning_id=c.planning_id, date=date).all()}
    if not djs:
        return CreneauxCompatiblesOut(date=date, matieres_reservees=sorted(e.matiere for e in reservees))
    epreuves_jour = db.query(Epreuve).filter(Epreuve.demi_journee_id.in_(list(djs.keys()))).all()

    exclue = _matiere_exclue(c)
    matieres_jour = sorted({e.matiere for e in epreuves_jour if not exclue or e.matiere.upper() != exclue})
    deja = {e.matiere for e in reservees}
    manquantes = [m for m in matieres_jour if m not in deja]

    creneaux = []
    for e in sorted(epreuves_jour, key=lambda x: (x.matiere, x.heure_debut)):
        if e.matiere not in manquantes or e.statut not in ("LIBRE", "PRERESERVEE"):
            continue
        motif = _conflit_horaire(e, reservees)
        debut, _ = _plage_occupee(e)
        creneaux.append(CreneauCompatibleOut(
            id=e.id,
            matiere=e.matiere,
            heure_prepa=f"{debut // 60:02d}:{debut % 60:02d}" if e.preparation_minutes else None,
            heure_debut=str(e.heure_debut)[:5],
            heure_fin=str(e.heure_fin)[:5],
            statut=e.statut,
            salle=e.salle.intitule if e.salle else None,
            compatible=motif is None,
            motif=motif,
        ))
    return CreneauxCompatiblesOut(
        date=date,
        matieres_reservees=sorted(deja),
        matieres_manquantes=manquantes,
        creneaux=creneaux,
    )


@router.post("/candidat/{candidat_id}/epreuve/{epreuve_id}/retirer")
def admin_retirer_epreuve(
    candidat_id: int,
    epreuve_id: int,
    body: RetirerEpreuveIn = RetirerEpreuveIn(),
    db: Session = Depends(get_db),
):
    """
    Retire UNE épreuve de l'inscription du candidat (cassage partiel du triplet) : les
    autres épreuves restent réservées. Le créneau retiré redevient LIBRE ou PRERESERVEE.
    S'il ne reste plus aucune épreuve, l'inscription est annulée.
    """
    if body.liberer_en not in ("LIBRE", "PRERESERVEE"):
        raise HTTPException(status_code=422, detail="liberer_en doit valoir LIBRE ou PRERESERVEE")
    insc = _get_active_inscription(candidat_id, db)
    if not insc:
        raise HTTPException(status_code=404, detail="Aucune inscription active")
    lien = next((ie for ie in insc.epreuves if ie.epreuve_id == epreuve_id), None)
    if lien is None:
        raise HTTPException(status_code=404, detail="Cette épreuve ne fait pas partie de l'inscription du candidat")

    ep = lien.epreuve
    ep.candidat_id = None
    ep.statut = body.liberer_en
    db.delete(lien)
    db.flush()
    db.refresh(insc)

    restantes = epreuves_valides(insc)
    if not restantes:
        insc.statut = "ANNULEE"
        insc.cancelled_at = _now()
        db.get(Candidat, candidat_id).statut = "IMPORTE"
    db.commit()
    return {
        "epreuve_id": epreuve_id,
        "statut": body.liberer_en,
        "epreuves_restantes": len(restantes),
        "inscription_annulee": not restantes,
    }


@router.post("/candidat/{candidat_id}/epreuve/{epreuve_id}/assigner")
def admin_assigner_epreuve(candidat_id: int, epreuve_id: int, db: Session = Depends(get_db)):
    """
    Assigne directement UNE épreuve au candidat, en l'ajoutant à son inscription (créée si
    besoin) sans toucher à ses autres réservations. Revérifie côté serveur : disponibilité,
    même journée, matière manquante, profil, absence de chevauchement horaire.
    """
    c = db.get(Candidat, candidat_id)
    if not c:
        raise HTTPException(status_code=404, detail="Candidat introuvable")
    ep = db.get(Epreuve, epreuve_id)
    if not ep:
        raise HTTPException(status_code=404, detail="Épreuve introuvable")
    dj = db.get(DemiJournee, ep.demi_journee_id)
    if dj.planning_id != c.planning_id:
        raise HTTPException(status_code=403, detail="Cette épreuve n'appartient pas au planning du candidat")
    if ep.statut not in ("LIBRE", "PRERESERVEE"):
        raise HTTPException(status_code=409, detail=f"Créneau {ep.matiere} {str(ep.heure_debut)[:5]} non disponible (statut : {ep.statut})")
    exclue = _matiere_exclue(c)
    if exclue and ep.matiere.upper() == exclue:
        raise HTTPException(status_code=409, detail=f"{ep.matiere} ne correspond pas au profil du candidat")

    insc = _get_active_inscription(candidat_id, db)
    reservees = epreuves_valides(insc) if insc else []
    if reservees:
        date_insc = db.get(DemiJournee, reservees[0].demi_journee_id).date
        if dj.date != date_insc:
            raise HTTPException(status_code=409, detail="Le créneau doit être le même jour que les autres épreuves du candidat")
        if any(e.matiere == ep.matiere for e in reservees):
            raise HTTPException(status_code=409, detail=f"Le candidat a déjà une épreuve de {ep.matiere}")
        motif = _conflit_horaire(ep, reservees)
        if motif:
            raise HTTPException(status_code=409, detail=f"Créneau incompatible : {motif}")

    if insc is None:
        insc = Inscription(candidat_id=candidat_id, statut="ACTIVE")
        db.add(insc)
        db.flush()
    ep.candidat_id = candidat_id
    ep.statut = "ATTRIBUEE"
    db.add(InscriptionEpreuve(inscription_id=insc.id, epreuve_id=ep.id))
    db.query(ListeAttente).filter_by(candidat_id=candidat_id).delete()
    c.statut = "INSCRIT"
    db.commit()
    return {"epreuve_id": ep.id, "statut": "ATTRIBUEE", "inscription_id": insc.id}


# ── Rappel à la demande (sans bouton : appel direct de l'API admin) ─────────────

class RappelManuelIn(BaseModel):
    email: str
    # Nombre de jours affiché dans le message ; vide = calculé d'après la date de l'oral
    jours: Optional[int] = None


@router.post("/rappel")
def envoyer_rappel_manuel(body: RappelManuelIn, db: Session = Depends(get_db)):
    """
    Envoie tout de suite l'email RAPPEL (Message-type éditable dans Paramétrages) au
    candidat inscrit dont l'adresse est `email`, quels que soient l'heure et le jour.
    Pour tester ou relancer un candidat. Si c'est un rappel J-1 / J-2, il est noté comme
    envoyé : la tâche automatique ne le renverra pas.
    """
    from sqlalchemy import func
    from zoneinfo import ZoneInfo
    from app.models.rappel_envoye import RappelEnvoye
    from app.services.email import preparer_rappel, send_email

    email = body.email.strip().lower()
    candidats = db.query(Candidat).filter(func.lower(Candidat.email) == email).all()
    if not candidats:
        raise HTTPException(status_code=404, detail="Aucun candidat avec cette adresse")
    insc = (
        db.query(Inscription)
        .filter(Inscription.candidat_id.in_([c.id for c in candidats]), Inscription.statut == "ACTIVE")
        .order_by(Inscription.id.desc())
        .first()
    )
    if not insc:
        raise HTTPException(status_code=409, detail="Ce candidat n'a pas d'inscription en cours")
    eps = epreuves_valides(insc)
    dates = [dj.date for dj in (db.get(DemiJournee, e.demi_journee_id) for e in eps) if dj]
    if not dates:
        raise HTTPException(status_code=409, detail="Inscription sans épreuve")
    aujourdhui = datetime.now(tz=ZoneInfo("Europe/Paris")).date()
    jours = body.jours if body.jours is not None else (min(dates) - aujourdhui).days
    candidat = db.get(Candidat, insc.candidat_id)
    message = preparer_rappel(db, candidat, eps, jours)
    if message is None:
        raise HTTPException(status_code=409, detail="Rappel impossible à préparer (adresse manquante ?)")
    ok = send_email(*message)
    if ok and jours in (1, 2):
        trace = db.query(RappelEnvoye).filter_by(inscription_id=insc.id, jours=jours).first()
        if trace:
            trace.envoye = True
        else:
            db.add(RappelEnvoye(
                inscription_id=insc.id, jours=jours,
                traite_le=datetime.now(timezone.utc).replace(tzinfo=None), envoye=True,
            ))
        db.commit()
    if not ok:
        raise HTTPException(status_code=502, detail="L'envoi a échoué (voir les logs du serveur : Brevo)")
    return {"envoye": True, "destinataire": message[0], "sujet": message[1], "jours": jours, "date_oral": str(min(dates))}
