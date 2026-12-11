"""
Gestion des planches (sujets PDF) et assignation aux épreuves.
Les fichiers PDF sont stockés directement en base (colonne BYTEA)
pour éviter la perte des fichiers sur les redémarrages Render.
"""
from __future__ import annotations

import io
import re
import zipfile
from datetime import date as Date, datetime
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.admin_guard import require_admin
from app.db.deps import get_db
from app.models.epreuve import Epreuve
from app.models.examinateur import Examinateur
from app.models.matiere import Matiere
from app.models.planche import Planche
from app.models.planche_historique import PlancheHistorique
from app.services.pdf_planches import lire_pdf, oublier_pdf
from app.services.planche_historique import journaliser_planche
from app.core.telechargement import content_disposition

def _nom_examinateur(db: Session, exam_id: Optional[int]) -> Optional[str]:
    if not exam_id:
        return None
    ex = db.get(Examinateur, exam_id)
    if not ex:
        return None
    return f"{ex.prenom} {ex.nom}".strip() if ex.prenom else ex.nom


def _noms_examinateurs(ep: Epreuve, planche: Planche, db: Session) -> tuple:
    """
    (examinateur principal, 2e examinateur) à imprimer sur le cartouche.
    Le principal retombe sur l'examinateur de la planche si l'épreuve n'en a pas ;
    le 2e n'existe que sur l'épreuve (None s'il n'y en a pas).
    """
    principal = _nom_examinateur(db, ep.examinateur_id or planche.examinateur_id) or "—"
    second = _nom_examinateur(db, ep.examinateur2_id)
    return principal, second


router = APIRouter(
    prefix="/admin/planches",
    tags=["planches"],
    dependencies=[Depends(require_admin)],
)


# ── Schemas ──────────────────────────────────────────────────────────────────

class PlancheOut(BaseModel):
    id: int
    nom: str
    fichier_path: str
    matiere_id: Optional[int]
    matiere_intitule: Optional[str]
    examinateur_id: Optional[int]
    examinateur_nom: Optional[str]
    statut: str
    couleur: Optional[str] = None
    planning_id: Optional[int] = None
    planning_nom: Optional[str] = None
    assignee: bool
    created_at: datetime

    class Config:
        from_attributes = True


class PlancheUpdate(BaseModel):
    nom: Optional[str] = None
    matiere_id: Optional[int] = None
    examinateur_id: Optional[int] = None
    statut: Optional[str] = None
    planning_id: Optional[int] = None
    # "#RRGGBB" ; null explicite = retour à la couleur automatique ; absent = inchangée
    couleur: Optional[str] = None


class AssignerPlancheIn(BaseModel):
    planche_id: int


# ── Helpers ──────────────────────────────────────────────────────────────────

def _is_assigned(planche_id: int, db: Session) -> bool:
    return db.query(Epreuve).filter(Epreuve.planche_id == planche_id).first() is not None


def _planche_out(p: Planche, db: Session) -> PlancheOut:
    matiere_intitule = None
    if p.matiere_id:
        m = db.get(Matiere, p.matiere_id)
        matiere_intitule = m.intitule if m else None

    examinateur_nom = None
    if p.examinateur_id:
        ex = db.get(Examinateur, p.examinateur_id)
        if ex:
            examinateur_nom = f"{ex.prenom} {ex.nom}".strip() if ex.prenom else ex.nom

    planning_nom = None
    if p.planning_id:
        from app.models.planning import Planning
        pl = db.get(Planning, p.planning_id)
        planning_nom = pl.nom if pl else None

    return PlancheOut(
        id=p.id,
        nom=p.nom,
        fichier_path=p.fichier_path,
        matiere_id=p.matiere_id,
        matiere_intitule=matiere_intitule,
        examinateur_id=p.examinateur_id,
        examinateur_nom=examinateur_nom,
        statut=p.statut,
        couleur=p.couleur,
        planning_id=p.planning_id,
        planning_nom=planning_nom,
        assignee=_is_assigned(p.id, db),
        created_at=p.created_at,
    )


def _verifier_planning(db: Session, planning_id: Optional[int]) -> None:
    from app.models.planning import Planning
    if planning_id is not None and db.get(Planning, planning_id) is None:
        raise HTTPException(status_code=404, detail="Planning introuvable")


def _get_pdf_bytes(db: Session, p: Planche) -> bytes:
    """Retourne les bytes du PDF (copie disque, sinon colonne BYTEA)."""
    data = lire_pdf(db, p)
    if not data:
        raise HTTPException(status_code=404, detail="Fichier introuvable (non stocké en base)")
    return data


# ── Routes ───────────────────────────────────────────────────────────────────

@router.get("/", response_model=List[PlancheOut])
def list_planches(
    matiere_id: Optional[int] = None,
    statut: Optional[str] = None,
    planning_id: Optional[int] = None,
    db: Session = Depends(get_db),
):
    q = db.query(Planche)
    if planning_id:
        q = q.filter(Planche.planning_id == planning_id)
    if matiere_id:
        q = q.filter(Planche.matiere_id == matiere_id)
    if statut:
        q = q.filter(Planche.statut == statut.upper())
    planches = q.order_by(Planche.nom).all()
    return [_planche_out(p, db) for p in planches]


@router.post("/upload", response_model=List[PlancheOut], status_code=201)
async def upload_planches(
    files: List[UploadFile] = File(...),
    matiere_id: Optional[int] = Form(None),
    examinateur_id: Optional[int] = Form(None),
    planning_id: Optional[int] = Form(None),
    db: Session = Depends(get_db),
):
    """Upload d'un ou plusieurs PDFs — stocke les bytes directement en base."""
    _verifier_planning(db, planning_id)
    result = []
    for upload in files:
        if not upload.filename or not upload.filename.lower().endswith(".pdf"):
            raise HTTPException(status_code=400, detail=f"'{upload.filename}' n'est pas un PDF.")

        stem = Path(upload.filename).stem
        data = await upload.read()
        # L'extension ".pdf" seule ne garantit rien sur le contenu réel — un fichier
        # renommé ou corrompu passait ce contrôle et ne cassait qu'au téléchargement du
        # cartouche (500 opaque). Vérifier l'en-tête PDF ici évite d'importer un fichier
        # inutilisable.
        if not data.startswith(b"%PDF-"):
            raise HTTPException(status_code=400, detail=f"'{upload.filename}' n'est pas un PDF valide (en-tête invalide).")

        planche = Planche(
            nom=stem,
            fichier_path=upload.filename,  # conservé pour référence nom d'origine
            fichier_data=data,
            matiere_id=matiere_id,
            examinateur_id=examinateur_id,
            planning_id=planning_id,
            statut="ACTIF",
            created_at=datetime.utcnow(),
        )
        db.add(planche)
        db.flush()
        result.append(_planche_out(planche, db))

    db.commit()
    return result


@router.patch("/{planche_id}", response_model=PlancheOut)
def update_planche(planche_id: int, body: PlancheUpdate, db: Session = Depends(get_db)):
    p = db.get(Planche, planche_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planche introuvable")
    if body.nom is not None:
        p.nom = body.nom
    if body.matiere_id is not None:
        p.matiere_id = body.matiere_id
    if body.examinateur_id is not None:
        p.examinateur_id = body.examinateur_id
    if body.statut is not None:
        p.statut = body.statut.upper()
    if body.planning_id is not None and body.planning_id != p.planning_id:
        _verifier_planning(db, body.planning_id)
        # Déjà assignée ailleurs : changer de planning rendrait ces assignations incohérentes
        from app.models.demi_journee import DemiJournee
        autre = (
            db.query(Epreuve.id)
            .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
            .filter(Epreuve.planche_id == p.id, DemiJournee.planning_id != body.planning_id)
            .first()
        )
        if autre:
            raise HTTPException(
                status_code=409,
                detail="Cette planche est assignée à des épreuves d'un autre planning : "
                       "retirez-la de ces épreuves avant de changer son planning.",
            )
        p.planning_id = body.planning_id
    if "couleur" in body.model_fields_set:
        if body.couleur is None:
            p.couleur = None
        elif re.fullmatch(r"#[0-9A-Fa-f]{6}", body.couleur.strip()):
            p.couleur = body.couleur.strip().upper()
        else:
            raise HTTPException(status_code=422, detail="Couleur invalide : format attendu #RRGGBB")
    db.commit()
    db.refresh(p)
    return _planche_out(p, db)


@router.delete("/{planche_id}", status_code=204)
def delete_planche(planche_id: int, db: Session = Depends(get_db)):
    p = db.get(Planche, planche_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planche introuvable")
    # Désassigner de toutes les épreuves avant suppression — en le journalisant
    for ep in db.query(Epreuve).filter(Epreuve.planche_id == planche_id).all():
        journaliser_planche(db, "PLANCHE_SUPPRIMEE", ep, p)
        ep.planche_id = None
    db.flush()
    db.delete(p)
    oublier_pdf(p)
    db.commit()


@router.get("/{planche_id}/download")
def download_planche(planche_id: int, db: Session = Depends(get_db)):
    """Télécharge le PDF original de la planche depuis la base."""
    p = db.get(Planche, planche_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planche introuvable")
    data = _get_pdf_bytes(db, p)
    return StreamingResponse(
        io.BytesIO(data),
        media_type="application/pdf",
        headers={"Content-Disposition": content_disposition(f"{p.nom}.pdf")},
    )


# ── Assignation planche → épreuve ────────────────────────────────────────────

@router.post("/epreuves/{epreuve_id}/assigner", response_model=dict)
def assigner_planche(epreuve_id: int, body: AssignerPlancheIn, db: Session = Depends(get_db)):
    ep = db.get(Epreuve, epreuve_id)
    if not ep:
        raise HTTPException(status_code=404, detail="Épreuve introuvable")
    p = db.get(Planche, body.planche_id)
    if not p:
        raise HTTPException(status_code=404, detail="Planche introuvable")
    if ep.planche_id == body.planche_id:
        return {"epreuve_id": epreuve_id, "planche_id": body.planche_id}
    from app.services.planches_planning import verifier_planning_planche
    verifier_planning_planche(db, p, ep)
    ancienne = db.get(Planche, ep.planche_id) if ep.planche_id else None
    journaliser_planche(
        db, "REMPLACEE" if ancienne else "ASSIGNEE", ep, p,
        ancienne_planche_nom=ancienne.nom if ancienne else None,
    )
    ep.planche_id = body.planche_id
    db.commit()
    return {"epreuve_id": epreuve_id, "planche_id": body.planche_id}


@router.delete("/epreuves/{epreuve_id}/assigner", status_code=204)
def desassigner_planche(epreuve_id: int, db: Session = Depends(get_db)):
    ep = db.get(Epreuve, epreuve_id)
    if not ep:
        raise HTTPException(status_code=404, detail="Épreuve introuvable")
    if ep.planche_id:
        journaliser_planche(db, "RETIREE", ep, db.get(Planche, ep.planche_id))
    ep.planche_id = None
    db.commit()


@router.get("/epreuves/{epreuve_id}/cartouche")
def download_cartouche(epreuve_id: int, db: Session = Depends(get_db)):
    """Télécharge le PDF avec cartouche candidat en overlay."""
    from app.models.candidat import Candidat
    from app.models.demi_journee import DemiJournee
    from app.services.pdf_cartouche import generate_planche_with_cartouche

    ep = db.get(Epreuve, epreuve_id)
    if not ep:
        raise HTTPException(status_code=404, detail="Épreuve introuvable")
    if not ep.planche_id:
        raise HTTPException(status_code=400, detail="Aucune planche assignée à cette épreuve")
    if not ep.candidat_id:
        raise HTTPException(status_code=400, detail="Aucun candidat assigné à cette épreuve")

    planche = db.get(Planche, ep.planche_id)
    candidat = db.get(Candidat, ep.candidat_id)
    dj = db.get(DemiJournee, ep.demi_journee_id)
    if not dj:
        raise HTTPException(status_code=400, detail="Demi-journée introuvable")

    original_bytes = _get_pdf_bytes(db, planche)

    examinateur_nom, examinateur2_nom = _noms_examinateurs(ep, planche, db)

    matiere_label = ep.matiere
    if not matiere_label and planche.matiere_id:
        m = db.get(Matiere, planche.matiere_id)
        if m:
            matiere_label = m.intitule

    heure_prep = None
    if ep.preparation_minutes:
        from datetime import datetime as _dt, timedelta
        prep_dt = _dt.combine(_dt.today(), ep.heure_debut) - timedelta(minutes=ep.preparation_minutes)
        heure_prep = prep_dt.time()

    from pypdf.errors import PyPdfError

    try:
        pdf_bytes = generate_planche_with_cartouche(
            original_pdf_bytes=original_bytes,
            candidat_nom=candidat.nom,
            candidat_prenom=candidat.prenom or "",
            matiere=matiere_label or "—",
            examinateur=examinateur_nom,
            examinateur2=examinateur2_nom,
            date_epreuve=dj.date,
            heure_preparation=heure_prep,
            heure_passage=ep.heure_debut,
        )
    except (PyPdfError, IndexError) as e:
        raise HTTPException(
            status_code=422,
            detail=f"Le fichier PDF de la planche « {planche.nom} » est invalide ou corrompu ({e}) — réimportez-le.",
        )

    journaliser_planche(db, "IMPRIMEE", ep, planche)
    db.commit()
    return StreamingResponse(
        io.BytesIO(pdf_bytes),
        media_type="application/pdf",
        headers={"Content-Disposition": content_disposition(f"{planche.nom}_{candidat.nom}.pdf")},
    )


# ── Impression groupée (ZIP) ──────────────────────────────────────────────────

class BatchCartoucheIn(BaseModel):
    epreuve_ids: List[int]


@router.post("/batch-cartouche")
def batch_cartouche(body: BatchCartoucheIn, db: Session = Depends(get_db)):
    """Génère un ZIP avec les PDFs cartouchés pour une liste d'épreuves."""
    from datetime import datetime as _dt, timedelta
    from app.models.candidat import Candidat
    from app.models.demi_journee import DemiJournee
    from app.services.pdf_cartouche import generate_planche_with_cartouche

    if not body.epreuve_ids:
        raise HTTPException(status_code=400, detail="Aucune épreuve sélectionnée")

    # ZIP écrit sur disque au-delà de 8 Mo plutôt qu'en mémoire
    import tempfile
    zip_buf = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)
    errors: List[str] = []
    count = 0

    with zipfile.ZipFile(zip_buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        for epreuve_id in body.epreuve_ids:
            ep = db.get(Epreuve, epreuve_id)
            if not ep or not ep.planche_id or not ep.candidat_id:
                errors.append(f"Épreuve {epreuve_id}: planche ou candidat manquant, ignorée")
                continue

            planche = db.get(Planche, ep.planche_id)
            candidat = db.get(Candidat, ep.candidat_id)
            dj = db.get(DemiJournee, ep.demi_journee_id)

            if not planche or not candidat or not dj:
                errors.append(f"Épreuve {epreuve_id}: données incomplètes, ignorée")
                continue

            original = lire_pdf(db, planche)
            if not original:
                errors.append(f"Épreuve {epreuve_id}: fichier PDF non disponible, ignorée")
                continue

            examinateur_nom, examinateur2_nom = _noms_examinateurs(ep, planche, db)

            matiere_label = ep.matiere
            if not matiere_label and planche.matiere_id:
                m = db.get(Matiere, planche.matiere_id)
                if m:
                    matiere_label = m.intitule

            heure_prep = None
            if ep.preparation_minutes:
                prep_dt = _dt.combine(_dt.today(), ep.heure_debut) - timedelta(minutes=ep.preparation_minutes)
                heure_prep = prep_dt.time()

            try:
                pdf_bytes = generate_planche_with_cartouche(
                    original_pdf_bytes=original,
                    candidat_nom=candidat.nom,
                    candidat_prenom=candidat.prenom or "",
                    matiere=matiere_label or "—",
                    examinateur=examinateur_nom,
                    examinateur2=examinateur2_nom,
                    date_epreuve=dj.date,
                    heure_preparation=heure_prep,
                    heure_passage=ep.heure_debut,
                )
                safe_nom = candidat.nom.replace(" ", "_")
                safe_prenom = (candidat.prenom or "").replace(" ", "_")
                heure_str = str(ep.heure_debut)[:5].replace(":", "-")
                filename = f"{heure_str}_{safe_nom}_{safe_prenom}_{matiere_label or 'matiere'}.pdf"
                zf.writestr(filename, pdf_bytes)
                journaliser_planche(db, "IMPRIMEE", ep, planche)
                count += 1
            except Exception as e:
                errors.append(f"Épreuve {epreuve_id}: erreur de génération — {e}")

    db.commit()  # lignes « IMPRIMEE » du journal
    if count == 0:
        raise HTTPException(status_code=400, detail="Aucun PDF généré. " + " | ".join(errors))

    zip_buf.seek(0)
    ts = datetime.utcnow().strftime("%Y%m%d_%H%M")
    return StreamingResponse(
        iter(lambda: zip_buf.read(64 * 1024), b""),
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="planches_{ts}.zip"'},
    )


# Import tardif (évite la circularité)
from pathlib import Path  # noqa: E402


# ── Historique des planches (journal en ajout seul) ───────────────────────────

class PlancheHistoriqueOut(BaseModel):
    id: int
    created_at: datetime
    action: str
    epreuve_id: Optional[int] = None
    planche_id: Optional[int] = None
    planning_id: Optional[int] = None
    planche_nom: Optional[str] = None
    ancienne_planche_nom: Optional[str] = None
    matiere: Optional[str] = None
    date_epreuve: Optional[Date] = None
    heure_debut: Optional[str] = None
    candidat_id: Optional[int] = None
    candidat_nom: Optional[str] = None
    examinateur_nom: Optional[str] = None

    class Config:
        from_attributes = True


@router.get("/historique", response_model=List[PlancheHistoriqueOut])
def historique_planches(planning_id: Optional[int] = None, db: Session = Depends(get_db)):
    """
    Journal complet des planches, du plus récent au plus ancien : assignations,
    remplacements, retraits, suppressions de planche et impressions. Jamais modifié ni
    purgé — c'est la trace de « qui a eu quel sujet, quand » du début à la fin.
    """
    q = db.query(PlancheHistorique)
    if planning_id is not None:
        q = q.filter(PlancheHistorique.planning_id == planning_id)
    return q.order_by(PlancheHistorique.created_at.desc(), PlancheHistorique.id.desc()).all()
