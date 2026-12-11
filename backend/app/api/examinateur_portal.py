"""
Portail examinateur : accès via code_acces unique, saisie de notes.
"""
from typing import List, Optional
from datetime import date as Date, datetime
from zoneinfo import ZoneInfo

_PARIS = ZoneInfo("Europe/Paris")

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Security, Request
from app.core import limitation
from app.core import mot_de_passe
from app.core.captcha import verifier_captcha
from app.services.monitoring import signaler_acteur
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from jwt import PyJWTError as JWTError
from pydantic import BaseModel
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.core.auth import (
    create_examinateur_token,
    decode_examinateur_token,
    generate_reset_token,
    hash_password,
    reset_token_expiry,
    verify_password,
    RESET_TOKEN_EXPIRE_MINUTES,
)
from app.db.deps import get_db
from app.models.examinateur import Examinateur
from app.models.epreuve import Epreuve
from app.models.demi_journee import DemiJournee
from app.models.candidat import Candidat
from app.models.note import Note
from app.models.salle import Salle
from app.models.planche import Planche
from app.core.telechargement import content_disposition

router = APIRouter(prefix="/examinateur", tags=["examinateur-portal"])

_bearer = HTTPBearer()


# ── Guard ─────────────────────────────────────────────────────────────────────

def get_current_examinateur(
    credentials: HTTPAuthorizationCredentials = Security(_bearer),
    db: Session = Depends(get_db),
) -> Examinateur:
    try:
        ex_id = decode_examinateur_token(credentials.credentials)
    except JWTError:
        raise HTTPException(status_code=401, detail="Token invalide ou expiré")
    ex = db.get(Examinateur, ex_id)
    if not ex:
        raise HTTPException(status_code=401, detail="Examinateur introuvable")
    return ex


# ── Schemas ───────────────────────────────────────────────────────────────────

class LoginIn(BaseModel):
    # Deux façons de se connecter : code d'accès (historique) OU email + mot de passe
    code_acces: Optional[str] = None
    email: Optional[str] = None
    password: Optional[str] = None
    captcha: Optional[str] = None


class LoginOut(BaseModel):
    access_token: str
    token_type: str = "bearer"


class ExaminateurMe(BaseModel):
    id: int
    nom: str
    prenom: str
    email: str
    matieres: List[str]
    a_un_mot_de_passe: bool = False
    mot_de_passe_provisoire: bool = False

    class Config:
        from_attributes = True


class EpreuveExaminateur(BaseModel):
    id: int
    date: Date
    matiere: str
    heure_debut: str
    heure_fin: str
    preparation_minutes: Optional[int]
    # « ABSENT » : absence pointée par le surveillant ou saisie par le service des admissions
    statut: str
    candidat_id: Optional[int]
    candidat_nom: Optional[str]
    candidat_prenom: Optional[str]
    note_valeur: Optional[float]
    note_statut: Optional[str]
    salle_intitule: Optional[str]
    salle_preparation_intitule: Optional[str]
    planche_nom: Optional[str]
    conflit_etablissement: bool = False
    note_commentaire: Optional[str] = None
    # True si l'examinateur connecté est le 2e examinateur de l'épreuve. Les deux examinateurs
    # du jury saisissent, modifient et valident la MÊME note (une note par candidat et matière).
    est_second_examinateur: bool = False
    # « Prénom Nom » de l'autre examinateur du jury, s'il y en a un
    co_examinateur: Optional[str] = None


class NoterIn(BaseModel):
    valeur: float
    commentaire: Optional[str] = None
    valider: bool = False   # True = passe en VALIDE + copie vers note_harmonisee


class NoterOut(BaseModel):
    note_id: int
    valeur: float
    statut: str
    commentaire: Optional[str] = None


class CodePerduIn(BaseModel):
    email: str
    captcha: Optional[str] = None


class MotDePasseOublieIn(BaseModel):
    email: str
    captcha: Optional[str] = None


class ReinitialiserMotDePasseIn(BaseModel):
    token: str
    new_password: str


class ChangerMotDePasseIn(BaseModel):
    current_password: Optional[str] = None   # facultatif tant qu'aucun mot de passe n'est défini
    new_password: str


# ── Routes ────────────────────────────────────────────────────────────────────

@router.post("/code-perdu")
def code_perdu(body: CodePerduIn, request: Request, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    """Ancienne route « code perdu » : redirigée vers « mot de passe oublié » (réponse neutre)."""
    # Les codes d'accès ne servent plus : on envoie le lien pour (re)définir le mot de passe.
    mot_de_passe_oublie(MotDePasseOublieIn(email=body.email, captcha=body.captcha), request, background_tasks, db)
    return {"sent": True}


@router.post("/login", response_model=LoginOut)
def login(body: LoginIn, request: Request, db: Session = Depends(get_db)):
    from sqlalchemy import func as _func
    # Connexion par email + mot de passe uniquement, comme l'espace candidat. La connexion par
    # code d'accès est désactivée : première connexion via « Mot de passe oublié ? ».
    if body.code_acces and not body.email:
        raise HTTPException(
            status_code=401,
            detail="La connexion par code d'accès n'est plus disponible. Connectez-vous avec votre email "
                   "et votre mot de passe (utilisez « Mot de passe oublié ? » pour le créer).",
        )
    if not body.email or not body.password:
        raise HTTPException(status_code=422, detail="Saisissez votre email et votre mot de passe")
    cles = limitation.cles_connexion("examinateur", body.email, request)
    limitation.verifier(cles)
    verifier_captcha(body.captcha)
    ex = db.query(Examinateur).filter(
        _func.lower(Examinateur.email) == body.email.strip().lower()
    ).first()
    if not ex or not ex.password_hash or not verify_password(body.password, ex.password_hash):
        limitation.echec(cles, "Email ou mot de passe incorrect.")
    limitation.effacer(cles[0][0])
    mot_de_passe.refuser_si_provisoire_expire(ex)
    token = create_examinateur_token(ex.id)
    signaler_acteur(request, "examinateur", ex.id)
    return LoginOut(access_token=token)


@router.post("/forgot-password", status_code=204)
def mot_de_passe_oublie(body: MotDePasseOublieIn, request: Request, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    """
    Envoie à l'examinateur un lien pour choisir un (nouveau) mot de passe — sert aussi à
    créer son premier mot de passe. Réponse toujours 204 (pas d'énumération des comptes),
    envoi en tâche de fond. Même fonctionnement que l'espace candidat.
    """
    cles = limitation.cles_connexion("examinateur-mdp", body.email, request)
    limitation.verifier(cles)
    verifier_captcha(body.captcha)
    limitation.noter(cles)
    from sqlalchemy import func as _func
    from app.services.email import build_reset_password_candidat, send_reset_password_candidat
    saisie = body.email.strip().lower()
    if not saisie:
        return
    ex = db.query(Examinateur).filter(_func.lower(Examinateur.email) == saisie).first()
    if ex and ex.email:
        ex.reset_token = generate_reset_token()
        ex.reset_token_expires_at = reset_token_expiry()
        sujet, corps, url = build_reset_password_candidat(
            ex.prenom, ex.nom, ex.email, ex.reset_token, RESET_TOKEN_EXPIRE_MINUTES, db=db, espace="examinateur",
        )
        background_tasks.add_task(send_reset_password_candidat, ex.email, ex.email, sujet, corps, url)
        db.commit()


@router.post("/reset-password", status_code=204)
def reinitialiser_mot_de_passe(body: ReinitialiserMotDePasseIn, db: Session = Depends(get_db)):
    """Définit le mot de passe avec le lien reçu par email (valable 30 min, usage unique)."""
    from datetime import datetime, timezone
    ex = db.query(Examinateur).filter_by(reset_token=body.token).first() if body.token else None
    if not ex or not ex.reset_token_expires_at:
        raise HTTPException(status_code=400, detail="Lien invalide ou expiré")
    if ex.reset_token_expires_at.replace(tzinfo=timezone.utc) < datetime.now(timezone.utc):
        raise HTTPException(status_code=400, detail="Lien invalide ou expiré")
    mot_de_passe.verifier(body.new_password)
    ex.password_hash = hash_password(body.new_password)
    ex.mot_de_passe_provisoire = False
    ex.reset_token = None
    ex.reset_token_expires_at = None
    db.commit()


@router.post("/me/change-password", status_code=204)
def changer_mot_de_passe(
    body: ChangerMotDePasseIn,
    ex: Examinateur = Depends(get_current_examinateur),
    db: Session = Depends(get_db),
):
    """Change le mot de passe de l'examinateur connecté (mot de passe actuel requis)."""
    if not ex.password_hash or not body.current_password or not verify_password(body.current_password, ex.password_hash):
        raise HTTPException(status_code=401, detail="Mot de passe actuel incorrect")
    mot_de_passe.verifier(body.new_password)
    ex.password_hash = hash_password(body.new_password)
    ex.mot_de_passe_provisoire = False
    db.commit()


@router.get("/contacts")
def contacts(ex: Examinateur = Depends(get_current_examinateur), db: Session = Depends(get_db)):
    """
    Page « Contact » de l'espace examinateur — éditable côté admin dans Paramétrages >
    Messages-type (code CONTACTS_EXAMINATEUR). Vide tant qu'un admin ne l'a pas enregistré
    (le modèle par défaut ne contient que des exemples).
    """
    from app.models.message_type import MessageType

    mt = db.query(MessageType).filter_by(code="CONTACTS_EXAMINATEUR").first()
    if not mt or not mt.enregistre_le:
        return {"corps_html": ""}
    return {"corps_html": mt.corps_html}


@router.get("/me", response_model=ExaminateurMe)
def me(ex: Examinateur = Depends(get_current_examinateur)):
    return ExaminateurMe(
        id=ex.id,
        nom=ex.nom,
        prenom=ex.prenom,
        email=ex.email,
        matieres=ex.matieres,
        a_un_mot_de_passe=bool(ex.password_hash),
        mot_de_passe_provisoire=bool(ex.mot_de_passe_provisoire),
    )


def _nom_co_examinateur(db: Session, epreuve, ex) -> Optional[str]:
    autre_id = epreuve.examinateur2_id if epreuve.examinateur_id == ex.id else epreuve.examinateur_id
    autre = db.get(Examinateur, autre_id) if autre_id else None
    return f"{autre.prenom} {autre.nom}".strip() if autre else None


@router.get("/me/epreuves", response_model=List[EpreuveExaminateur])
def mes_epreuves(
    ex: Examinateur = Depends(get_current_examinateur),
    db: Session = Depends(get_db),
):
    # Espace examinateur : une épreuve n'apparaît (liste, exports PDF/Excel) qu'une fois
    # qu'un candidat y est affecté — les créneaux encore vides restent masqués.
    return _epreuves_examinateur(ex, db)


def _epreuves_examinateur(
    ex: Examinateur,
    db: Session,
    inclure_sans_candidat: bool = False,
    planning_id: Optional[int] = None,
) -> List[EpreuveExaminateur]:
    """
    Épreuves de l'examinateur (principal ou 2e). L'espace examinateur n'affiche que celles
    qui ont un candidat ; l'export depuis l'admin peut inclure les créneaux encore vides et
    se limiter à un planning.
    """
    q = (
        db.query(Epreuve, DemiJournee)
        .join(DemiJournee, Epreuve.demi_journee_id == DemiJournee.id)
        .filter(or_(Epreuve.examinateur_id == ex.id, Epreuve.examinateur2_id == ex.id))
    )
    if not inclure_sans_candidat:
        q = q.filter(Epreuve.candidat_id.isnot(None))
    if planning_id is not None:
        q = q.filter(DemiJournee.planning_id == planning_id)
    rows = q.order_by(DemiJournee.date, Epreuve.heure_debut).all()

    result = []
    for epreuve, dj in rows:
        candidat = db.get(Candidat, epreuve.candidat_id) if epreuve.candidat_id else None
        note = None
        if candidat:
            note = (
                db.query(Note)
                .filter_by(candidat_id=candidat.id, matiere=epreuve.matiere)
                .first()
            )
        salle = db.get(Salle, epreuve.salle_id) if epreuve.salle_id else None
        salle_prep = db.get(Salle, epreuve.salle_preparation_id) if epreuve.salle_preparation_id else None
        planche = db.get(Planche, epreuve.planche_id) if epreuve.planche_id else None
        conflit = bool(
            candidat and ex.code_uai and candidat.code_uai
            and ex.code_uai.strip().upper() == candidat.code_uai.strip().upper()
        )
        result.append(EpreuveExaminateur(
            id=epreuve.id,
            date=dj.date,
            matiere=epreuve.matiere,
            heure_debut=str(epreuve.heure_debut)[:5],
            heure_fin=str(epreuve.heure_fin)[:5],
            preparation_minutes=epreuve.preparation_minutes,
            statut=epreuve.statut,
            candidat_id=candidat.id if candidat else None,
            candidat_nom=candidat.nom if candidat else None,
            candidat_prenom=candidat.prenom if candidat else None,
            note_valeur=note.valeur if note else None,
            note_statut=note.statut if note else None,
            salle_intitule=salle.intitule if salle else None,
            salle_preparation_intitule=salle_prep.intitule if salle_prep else None,
            planche_nom=planche.nom if planche else None,
            conflit_etablissement=conflit,
            note_commentaire=note.commentaire if note else None,
            est_second_examinateur=epreuve.examinateur_id != ex.id,
            co_examinateur=_nom_co_examinateur(db, epreuve, ex),
        ))
    return result


@router.get("/me/epreuves/{epreuve_id}/planche")
def voir_planche(
    epreuve_id: int,
    ex: Examinateur = Depends(get_current_examinateur),
    db: Session = Depends(get_db),
):
    """Retourne le PDF de la planche assignée à une épreuve de l'examinateur."""
    import io
    from fastapi.responses import StreamingResponse
    from app.services.pdf_planches import lire_pdf
    epreuve = db.get(Epreuve, epreuve_id)
    if not epreuve or (epreuve.examinateur_id != ex.id and epreuve.examinateur2_id != ex.id):
        raise HTTPException(status_code=404, detail="Épreuve introuvable")
    if not epreuve.candidat_id:
        # Cohérent avec mes_epreuves : une épreuve sans candidat n'est pas visible
        raise HTTPException(status_code=404, detail="Épreuve introuvable")
    if not epreuve.planche_id:
        raise HTTPException(status_code=404, detail="Aucun sujet assigné à cette épreuve")
    planche = db.get(Planche, epreuve.planche_id)
    data = lire_pdf(db, planche) if planche else None
    if not data:
        raise HTTPException(status_code=404, detail="Fichier introuvable")
    return StreamingResponse(
        io.BytesIO(data),
        media_type="application/pdf",
        headers={"Content-Disposition": content_disposition(f"{planche.nom}.pdf", inline=True)},
    )


_JOURS_FR = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"]
_MOIS_FR = ["", "janvier", "février", "mars", "avril", "mai", "juin",
            "juillet", "août", "septembre", "octobre", "novembre", "décembre"]


def _planning_examinateur(
    ex: Examinateur,
    db: Session,
    date: Optional[Date],
    inclure_sans_candidat: bool = False,
    planning_id: Optional[int] = None,
    garder=None,
) -> list:
    """
    Lignes du planning de l'examinateur (communes aux exports Excel et PDF), triées par
    date puis heure — filtrées sur une journée si `date` est fourni (filtre de la page).
    """
    lignes = []
    for ep in _epreuves_examinateur(ex, db, inclure_sans_candidat, planning_id):
        if date and ep.date != date:
            continue
        # Filtres supplémentaires (export admin : ceux de la liste des créneaux de la fiche)
        if garder is not None and not garder(ep):
            continue
        heure_prep = ""
        if ep.preparation_minutes:
            h, m = map(int, ep.heure_debut.split(":"))
            prep_min = ((h * 60 + m - ep.preparation_minutes) % 1440 + 1440) % 1440
            heure_prep = f"{prep_min // 60:02d}:{prep_min % 60:02d}"
        lignes.append({
            "ep": ep,
            "date_courte": ep.date.strftime("%d-%m-%Y"),
            "date_longue": f"{_JOURS_FR[ep.date.weekday()]} {ep.date.day} {_MOIS_FR[ep.date.month]} {ep.date.year}",
            "heure_prep": heure_prep,
            "candidat": f"{ep.candidat_nom or ''} {ep.candidat_prenom or ''}".strip() if ep.candidat_id else "",
            "role": "2e examinateur" if ep.est_second_examinateur else "Principal",
        })
    lignes.sort(key=lambda l: (l["ep"].date, l["ep"].heure_debut))
    return lignes


def _nom_fichier_planning(ex: Examinateur, date: Optional[Date], ext: str) -> str:
    suffixe = f"_{date.strftime('%d-%m-%Y')}" if date else ""
    return f"{ex.nom}_{ex.prenom}_planning{suffixe}.{ext}".replace(" ", "_")


@router.get("/me/epreuves/export")
def export_planning(
    date: Optional[Date] = None,
    ex: Examinateur = Depends(get_current_examinateur),
    db: Session = Depends(get_db),
):
    """Export Excel du planning + notes de l'examinateur (une journée si `date` est fourni)."""
    return exporter_planning_excel(ex, db, date)


def exporter_planning_excel(
    ex: Examinateur,
    db: Session,
    date: Optional[Date] = None,
    inclure_sans_candidat: bool = False,
    planning_id: Optional[int] = None,
    garder=None,
):
    """Construit l'export Excel (utilisé par l'espace examinateur et par l'admin)."""
    import io as _io
    import openpyxl
    from openpyxl.styles import Font, PatternFill, Alignment
    from fastapi.responses import Response as _Response

    lignes = _planning_examinateur(ex, db, date, inclure_sans_candidat, planning_id, garder)

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Planning"

    headers = [
        "Date", "Matière", "Heure prépa", "Début passage", "Fin passage", "Candidat",
        "Salle prépa", "Salle", "Sujet", "Rôle", "Présence", "Note /20", "Statut note", "Commentaire", "⚠ Conflit établ.",
    ]
    ws.append(headers)
    for cell in ws[1]:
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="C62828")
        cell.alignment = Alignment(horizontal="center")
    ws.freeze_panes = "A2"

    for l in lignes:
        ep = l["ep"]
        ws.append([
            l["date_courte"], ep.matiere, l["heure_prep"], ep.heure_debut, ep.heure_fin,
            l["candidat"],
            ep.salle_preparation_intitule or "",
            ep.salle_intitule or "",
            ep.planche_nom or "",
            l["role"],
            "Absent" if ep.candidat_id and ep.statut == "ABSENT" else "",
            ep.note_valeur if ep.note_valeur is not None else "",
            ep.note_statut or "",
            ep.note_commentaire or "",
            "OUI" if ep.conflit_etablissement else "",
        ])

    for col in ws.columns:
        max_len = max((len(str(c.value or "")) for c in col), default=8)
        ws.column_dimensions[col[0].column_letter].width = min(max_len + 4, 40)

    buf = _io.BytesIO()
    wb.save(buf)
    return _Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": content_disposition(_nom_fichier_planning(ex, date, "xlsx"))},
    )


@router.get("/me/epreuves/export-pdf")
def export_planning_pdf(
    date: Optional[Date] = None,
    ex: Examinateur = Depends(get_current_examinateur),
    db: Session = Depends(get_db),
):
    """
    Export PDF imprimable du planning de l'examinateur (A4 paysage, un bloc par journée).
    Les notes n'y figurent pas (elles restent dans l'export Excel) ; le commentaire saisi
    avec la note y figure, en dernière colonne.
    """
    return exporter_planning_pdf(ex, db, date)


def exporter_planning_pdf(
    ex: Examinateur,
    db: Session,
    date: Optional[Date] = None,
    inclure_sans_candidat: bool = False,
    planning_id: Optional[int] = None,
    garder=None,
):
    """Construit l'export PDF (utilisé par l'espace examinateur et par l'admin)."""
    import io as _io
    from datetime import datetime as _dt
    from fastapi.responses import Response as _Response
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    from xml.sax.saxutils import escape as _xml_escape

    lignes = _planning_examinateur(ex, db, date, inclure_sans_candidat, planning_id, garder)
    rouge = colors.HexColor("#C62828")

    titre_st = ParagraphStyle("titre", fontName="Helvetica-Bold", fontSize=16, leading=20, textColor=colors.black, spaceAfter=4)
    sous_st = ParagraphStyle("sous", fontName="Helvetica", fontSize=9, leading=12, textColor=colors.HexColor("#333333"))
    jour_st = ParagraphStyle("jour", fontName="Helvetica-Bold", fontSize=11, textColor=rouge, spaceBefore=8, spaceAfter=4)
    cell_st = ParagraphStyle("cell", fontName="Helvetica", fontSize=8.5, leading=10.5, textColor=colors.black)

    buf = _io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=landscape(A4),
        leftMargin=12 * mm, rightMargin=12 * mm, topMargin=12 * mm, bottomMargin=12 * mm,
        title=f"Planning — {ex.prenom} {ex.nom}", author="ENSAE — Oraux ECG",
    )

    story = [
        Paragraph(_xml_escape(f"Planning des oraux — {ex.prenom} {ex.nom.upper()}"), titre_st),
        Paragraph(
            ("Journée du " + lignes[0]["date_longue"] if date and lignes else "Toutes les journées")
            + f" · {len(lignes)} épreuve{'s' if len(lignes) > 1 else ''}"
            + f" · généré le {_dt.now(tz=_PARIS).strftime('%d-%m-%Y à %H:%M')}",
            sous_st,
        ),
        Spacer(1, 6 * mm),
    ]

    if not lignes:
        story.append(Paragraph("Aucune épreuve à afficher.", cell_st))

    entetes = ["Prépa", "Passage", "Matière", "Candidat", "Salle prépa", "Salle", "Sujet", "Rôle", "Commentaire"]
    # Total = 273 mm, la largeur utile d'un A4 paysage avec 12 mm de marge de chaque côté
    largeurs = [14 * mm, 24 * mm, 22 * mm, 44 * mm, 21 * mm, 16 * mm, 42 * mm, 23 * mm, 66 * mm]

    jours: dict = {}
    for l in lignes:
        jours.setdefault(l["ep"].date, []).append(l)

    for _, lignes_jour in jours.items():
        story.append(Paragraph(lignes_jour[0]["date_longue"], jour_st))
        data = [entetes]
        for l in lignes_jour:
            ep = l["ep"]
            data.append([
                l["heure_prep"] or "—",
                f"{ep.heure_debut} – {ep.heure_fin}",
                Paragraph(_xml_escape(ep.matiere), cell_st),
                Paragraph(
                    (_xml_escape(l["candidat"]) + (" <b>(ABSENT)</b>" if ep.statut == "ABSENT" else ""))
                    if l["candidat"] else "<i>Aucun candidat</i>", cell_st,
                ),
                ep.salle_preparation_intitule or "—",
                ep.salle_intitule or "—",
                Paragraph(_xml_escape(ep.planche_nom) if ep.planche_nom else "<i>Non affecté</i>", cell_st),
                Paragraph(l["role"], cell_st),
                # Commentaire saisi avec la note (échappé : texte libre de l'examinateur)
                Paragraph(_xml_escape(ep.note_commentaire) if ep.note_commentaire else "—", cell_st),
            ])
        t = Table(data, colWidths=largeurs, repeatRows=1)
        t.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), rouge),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
            ("FONTSIZE", (0, 0), (-1, -1), 8.5),
            ("TEXTCOLOR", (0, 1), (-1, -1), colors.black),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F5F5F5")]),
            ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#BDBDBD")),
            ("TOPPADDING", (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ]))
        story.append(t)

    doc.build(story)
    return _Response(
        content=buf.getvalue(),
        media_type="application/pdf",
        headers={"Content-Disposition": content_disposition(_nom_fichier_planning(ex, date, "pdf"))},
    )


@router.get("/me/stats")
def mes_stats(
    ex: Examinateur = Depends(get_current_examinateur),
    db: Session = Depends(get_db),
):
    """Stats de notation : mes notes vs toutes les notes pour mes matières."""
    import math

    def _stats(values):
        if not values:
            return {"count": 0, "moyenne": None, "ecart_type": None, "min": None, "max": None}
        n = len(values)
        moy = sum(values) / n
        et = math.sqrt(sum((v - moy) ** 2 for v in values) / n) if n > 1 else 0.0
        return {"count": n, "moyenne": round(moy, 2), "ecart_type": round(et, 2), "min": min(values), "max": max(values)}

    result = {}
    for matiere in ex.matieres:
        # Mes notes
        mes_rows = (
            db.query(Note)
            .join(Epreuve, (Epreuve.candidat_id == Note.candidat_id) & (Epreuve.matiere == Note.matiere))
            .filter(
                or_(Epreuve.examinateur_id == ex.id, Epreuve.examinateur2_id == ex.id),
                Note.matiere == matiere,
                Note.valeur.isnot(None),
            )
            .all()
        )
        # Toutes les notes pour cette matière
        toutes_rows = db.query(Note).filter(Note.matiere == matiere, Note.valeur.isnot(None)).all()

        result[matiere] = {
            "mes_notes": _stats([n.valeur for n in mes_rows]),
            "toutes_notes": _stats([n.valeur for n in toutes_rows]),
        }
    return result


@router.post("/me/epreuves/{epreuve_id}/noter", response_model=NoterOut)
def noter(
    epreuve_id: int,
    body: NoterIn,
    ex: Examinateur = Depends(get_current_examinateur),
    db: Session = Depends(get_db),
):
    epreuve = db.get(Epreuve, epreuve_id)
    # Les deux examinateurs du jury (principal et 2e) peuvent saisir la note commune
    if not epreuve or ex.id not in (epreuve.examinateur_id, epreuve.examinateur2_id):
        raise HTTPException(status_code=404, detail="Épreuve introuvable")
    if not epreuve.candidat_id:
        raise HTTPException(status_code=400, detail="Aucun candidat assigné à cette épreuve")
    if epreuve.statut == "ABSENT":
        raise HTTPException(
            status_code=409,
            detail="Ce candidat est marqué absent : il ne peut pas être noté. S'il s'est présenté, "
                   "demandez au surveillant ou au service des admissions de corriger l'absence.",
        )
    # Pas de note avant le début de l'épreuve (heure de Paris)
    dj = db.get(DemiJournee, epreuve.demi_journee_id)
    if dj is not None:
        debut = datetime.combine(dj.date, epreuve.heure_debut, tzinfo=_PARIS)
        if datetime.now(tz=_PARIS) < debut:
            raise HTTPException(
                status_code=403,
                detail=f"La note pourra être saisie à partir du début de l'épreuve, "
                       f"le {dj.date.strftime('%d/%m/%Y')} à {epreuve.heure_debut.strftime('%H:%M')}.",
            )
    from app.services.notes import verifier_note
    verifier_note(body.valeur)

    note = (
        db.query(Note)
        .filter_by(candidat_id=epreuve.candidat_id, matiere=epreuve.matiere)
        .first()
    )
    # Bloquer la modification si note déjà harmonisée ou publiée
    if note and note.statut in ("HARMONISE", "PUBLIE"):
        raise HTTPException(status_code=403, detail="Cette note est verrouillée (harmonisée ou publiée)")
    # Note validée = définitive (comme à l'écran). Sans ce contrôle, une page pas à jour (autre
    # membre du jury) changeait la note sans changer l'harmonisée, qui est celle publiée.
    if note and note.statut == "VALIDE":
        # Même note renvoyée (clic répété, réponse perdue) : déjà enregistrée, pas d'erreur
        if note.valeur == body.valeur and (body.commentaire is None or body.commentaire == (note.commentaire or "")):
            return NoterOut(note_id=note.id, valeur=note.valeur, statut=note.statut, commentaire=note.commentaire)
        raise HTTPException(status_code=403, detail="Cette note a été validée : elle est définitive et ne peut plus être modifiée.")

    if note:
        note.valeur = body.valeur
        if body.commentaire is not None:
            note.commentaire = body.commentaire
    else:
        note = Note(
            candidat_id=epreuve.candidat_id,
            matiere=epreuve.matiere,
            valeur=body.valeur,
            statut="BROUILLON",
            commentaire=body.commentaire,
        )
        db.add(note)

    # Traçabilité : les deux membres du jury peuvent saisir la note commune
    from app.services.notes import auteur_examinateur, maintenant_utc
    note.saisie_par = auteur_examinateur(ex)
    note.saisie_le = maintenant_utc()
    if body.valider:
        note.statut = "VALIDE"
        note.note_harmonisee = body.valeur  # copie automatique vers harmonisée
        note.validee_par, note.validee_le = note.saisie_par, note.saisie_le

    db.commit()
    db.refresh(note)
    return NoterOut(note_id=note.id, valeur=note.valeur, statut=note.statut, commentaire=note.commentaire)
