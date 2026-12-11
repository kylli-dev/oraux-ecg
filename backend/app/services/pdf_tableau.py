"""
PDF d'un tableau simple (A4 paysage, en-tête rouge), pour les exports admin dont les
lignes sont calculées à l'écran — et suivent donc exactement les filtres affichés.
Même présentation que le planning PDF des examinateurs.
"""
from __future__ import annotations

import io
from datetime import datetime
from typing import List, Optional
from xml.sax.saxutils import escape
from zoneinfo import ZoneInfo

_PARIS = ZoneInfo("Europe/Paris")
LIGNES_MAX = 10000
COLONNES_MAX = 20


def tableau_pdf(titre: str, sous_titre: Optional[str], entetes: List[str], lignes: List[List[str]]) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    rouge = colors.HexColor("#C62828")
    titre_st = ParagraphStyle("titre", fontName="Helvetica-Bold", fontSize=16, leading=20, spaceAfter=4)
    sous_st = ParagraphStyle("sous", fontName="Helvetica", fontSize=9, leading=12, textColor=colors.HexColor("#333333"))
    cell_st = ParagraphStyle("cell", fontName="Helvetica", fontSize=8, leading=10)
    tete_st = ParagraphStyle("tete", parent=cell_st, fontName="Helvetica-Bold", textColor=colors.white)

    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=landscape(A4),
        leftMargin=12 * mm, rightMargin=12 * mm, topMargin=12 * mm, bottomMargin=12 * mm,
        title=titre, author="ENSAE — Oraux ECG",
    )
    genere = f"généré le {datetime.now(tz=_PARIS).strftime('%d-%m-%Y à %H:%M')}"
    story = [
        Paragraph(escape(titre), titre_st),
        Paragraph(escape(f"{sous_titre} · {genere}" if sous_titre else genere), sous_st),
        Spacer(1, 6 * mm),
    ]
    if not lignes:
        story.append(Paragraph("Aucune ligne à afficher.", cell_st))
    else:
        n = len(entetes)
        # Largeur de chaque colonne proportionnelle à son contenu le plus long (bornée),
        # sur les 273 mm utiles d'un A4 paysage
        poids = []
        for i in range(n):
            longueur = max([len(entetes[i])] + [len(l[i]) if i < len(l) else 0 for l in lignes[:500]])
            poids.append(min(max(longueur, 9), 40))
        total = sum(poids)
        largeurs = [273 * mm * p / total for p in poids]
        data = [[Paragraph(escape(h), tete_st) for h in entetes]]
        for l in lignes:
            cellules = (list(l) + [""] * n)[:n]
            data.append([Paragraph(escape(c) if c else "—", cell_st) for c in cellules])
        t = Table(data, colWidths=largeurs, repeatRows=1)
        t.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), rouge),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F5F5F5")]),
            ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#BDBDBD")),
            ("TOPPADDING", (0, 0), (-1, -1), 3),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ]))
        story.append(t)
    doc.build(story)
    return buf.getvalue()
