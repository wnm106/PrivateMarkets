"""Builds the two PDF agent notices in this folder (python3 make_pdfs.py). Needs reportlab.

Each mimics a different agent's layout: a boxed rate-set table, and a letter-style
amendment and exchange notice with a tranche table. The text layer is what the notice
reader reads.
"""
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

styles = getSampleStyleSheet()


def rate_set():
    doc = SimpleDocTemplate('01-quillon-health-rate-set.pdf', pagesize=letter, title='Interest Rate Notice')
    grid = [
        ['Borrower', 'Quillon Health, Inc.'],
        ['Facility', 'Senior Secured Term Loan'],
        ['Notice type', 'Interest Rate Set / Rollover'],
        ['Current interest period ends', '31-Dec-2026'],
        ['New interest period', '31-Dec-2026 to 31-Mar-2027'],
        ['Benchmark', 'Compounded SOFR'],
        ['Benchmark rate', '4.1250%'],
        ['Applicable margin', '7.0000%'],
        ['All-in rate', '11.1250%'],
        ['Facility amount outstanding', 'USD 60,000,000.00'],
        ['Next interest payment date', '31-Mar-2027'],
    ]
    table = Table(grid, colWidths=[200, 280])
    table.setStyle(TableStyle([
        ('GRID', (0, 0), (-1, -1), 0.5, colors.grey),
        ('BACKGROUND', (0, 0), (0, -1), colors.HexColor('#eef2f7')),
        ('FONTNAME', (0, 0), (0, -1), 'Helvetica-Bold'),
        ('FONTSIZE', (0, 0), (-1, -1), 9.5),
    ]))
    doc.build([
        Paragraph('NORTHGATE AGENCY SERVICES', styles['Title']),
        Paragraph('Administrative Agent | Notice reference NAS-QH-27Q1-RS', styles['Normal']),
        Spacer(1, 14),
        Paragraph('INTEREST RATE NOTICE', styles['Heading2']),
        Paragraph('To: The Lenders party to the Credit Agreement', styles['Normal']),
        Spacer(1, 8),
        table,
        Spacer(1, 12),
        Paragraph('The rate above applies to the outstanding loans for the new interest period. Interest is calculated on an actual/360 basis.', styles['Normal']),
    ])


def restructuring():
    doc = SimpleDocTemplate('04-kestrel-aerospace-restructuring.pdf', pagesize=letter, title='Notice of Amendment and Exchange')
    tranches = [
        ['Tranche', 'Principal amount', 'Margin', 'Maturity'],
        ['First Out Term Loan', 'USD 18,000,000.00', 'SOFR + 4.50%', 'June 30, 2030'],
        ['Last Out Term Loan', 'USD 12,000,000.00', 'SOFR + 7.75%', 'June 30, 2031'],
        ['Total', 'USD 30,000,000.00', '', ''],
    ]
    table = Table(tranches, colWidths=[150, 130, 100, 100])
    table.setStyle(TableStyle([
        ('LINEBELOW', (0, 0), (-1, 0), 0.8, colors.black),
        ('LINEABOVE', (0, -1), (-1, -1), 0.8, colors.black),
        ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
        ('FONTSIZE', (0, 0), (-1, -1), 9.5),
    ]))
    body = [
        Paragraph('ALDER POINT AGENCY SERVICES', styles['Title']),
        Paragraph('December 1, 2026', styles['Normal']),
        Spacer(1, 10),
        Paragraph('NOTICE OF AMENDMENT NO. 3 AND EXCHANGE', styles['Heading2']),
        Paragraph('Re: Kestrel Aerospace Corp. - Senior Secured Term Loan (Agent ref. APAS-KA-0003)', styles['Normal']),
        Spacer(1, 8),
        Paragraph(
            'Reference is made to the Credit Agreement among Kestrel Aerospace Corp., as Borrower, the Lenders party thereto '
            'and Alder Point Agency Services, as Administrative Agent. The Required Lenders have approved Amendment No. 3, '
            'effective as of December 1, 2026 (the Effective Date). On the Effective Date the existing Term Loan, with '
            'principal outstanding of USD 30,000,000.00, is exchanged in full, without any payment of cash, into the tranches below.',
            styles['Normal']),
        Spacer(1, 10),
        table,
        Spacer(1, 10),
        Paragraph('Each Lender receives each new tranche pro rata to its share of the existing Term Loan. Accrued and unpaid interest '
                  'on the existing Term Loan through the Effective Date is carried into the new tranches.', styles['Normal']),
    ]
    doc.build(body)


rate_set()
restructuring()
