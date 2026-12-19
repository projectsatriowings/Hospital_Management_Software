import PDFDocument from 'pdfkit';
import { formatDateTimeIN } from '../utils/hospitalTime';

export interface InvoicePdfData {
  hospitalName?: string;
  hospitalAddress?: string;
  hospitalGstin?: string;
  billNumber: string;
  billDate?: Date;
  status?: string;
  billType?: string;
  patient?: {
    mrn?: string;
    name?: string;
    gender?: string;
    age?: number;
    phone?: string;
  };
  items?: Array<{
    serviceName: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    sourceModule?: string;
  }>;
  subTotal?: number;
  totalTax?: number;
  discountAmount?: number;
  grossTotal?: number;
  paidAmount?: number;
  outstandingAmount?: number;
}

export interface ReceiptPdfData {
  hospitalName?: string;
  receiptNumber: string;
  paymentDate?: Date;
  billNumber?: string;
  patient?: {
    mrn?: string;
    name?: string;
    phone?: string;
  };
  amount: number;
  paymentMethod?: string;
  transactionRef?: string;
  cashierName?: string;
}

export interface LabReportPdfData {
  hospitalName?: string;
  reportId?: string;
  sampleId?: string;
  collectionTime?: Date;
  verifiedTime?: Date;
  patient?: {
    mrn?: string;
    name?: string;
    gender?: string;
    age?: number;
  };
  doctorName?: string;
  specimenType?: string;
  results?: Array<{
    parameterName: string;
    value: string;
    unit?: string;
    referenceRange?: string;
    flag?: string;
  }>;
  verifiedByName?: string;
  criticalNotice?: string;
}

function numberToIndianWords(amount: number): string {
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  const twoDigit = (n: number) => (n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? ` ${ones[n % 10]}` : ''}`);
  const intToWords = (n: number): string => {
    if (n === 0) return 'Zero';
    let out = '';
    const crore = Math.floor(n / 10000000);
    const lakh = Math.floor((n % 10000000) / 100000);
    const thousand = Math.floor((n % 100000) / 1000);
    const hundred = Math.floor((n % 1000) / 100);
    const rest = n % 100;
    if (crore) out += `${intToWords(crore)} Crore `;
    if (lakh) out += `${twoDigit(lakh)} Lakh `;
    if (thousand) out += `${twoDigit(thousand)} Thousand `;
    if (hundred) out += `${ones[hundred]} Hundred `;
    if (rest) out += `${twoDigit(rest)}`;
    return out.trim();
  };
  const safe = Math.max(0, Number(amount) || 0);
  const rupees = Math.floor(safe);
  const paise = Math.round((safe - rupees) * 100);
  return paise > 0
    ? `Rupees ${intToWords(rupees)} and ${twoDigit(paise)} Paise Only`
    : `Rupees ${intToWords(rupees)} Only`;
}

export class PdfService {
  /**
   * Generates a clinical/financial tax invoice PDF
   */
  async generateInvoicePdf(rawData: any): Promise<Buffer> {
    const data: InvoicePdfData = {
      hospitalName: rawData.hospitalName || rawData.hospital?.name || 'Hospital',
      hospitalAddress: rawData.hospitalAddress || '',
      hospitalGstin: rawData.hospitalGstin || '',
      billNumber: rawData.billNumber || 'INV-000000',
      billDate: rawData.billDate || rawData.createdAt || new Date(),
      status: rawData.status || 'FINALIZED',
      billType: rawData.billType || 'OPD',
      patient: {
        mrn: rawData.patient?.mrn || 'N/A',
        name: rawData.patient?.name || `${rawData.patient?.firstName || ''} ${rawData.patient?.lastName || ''}`.trim() || 'Patient',
        gender: rawData.patient?.gender || 'N/A',
        phone: rawData.patient?.mobile || rawData.patient?.phone || '',
      },
      items: (rawData.items || []).map((i: any) => {
        const qty = Number(i.quantity) || 1;
        const unitPrice = Number(i.unitPrice) || 0;
        const lineTotal =
          Number(i.lineTotal ?? i.netAmount ?? i.totalPrice) || Number((qty * unitPrice).toFixed(2));
        const mod = String(i.sourceModule || rawData.billType || 'OPD').toUpperCase();
        const hsnSac = i.hsnCode || i.sacCode || (mod === 'PHARMACY' ? 'HSN 3004' : 'SAC 999311');
        return {
          serviceName: `${i.serviceName || i.description || i.chargeMaster?.name || 'Clinical Service'} (${hsnSac})`,
          quantity: qty,
          unitPrice,
          lineTotal,
          sourceModule: mod,
        };
      }),
      subTotal: Number(rawData.subTotal) || 0,
      totalTax: Number(rawData.totalTax) || 0,
      discountAmount: Number(rawData.totalDiscount || rawData.discountAmount) || 0,
      grossTotal: Number(rawData.grossTotal) || 0,
      paidAmount: Number(rawData.paidAmount) || 0,
      outstandingAmount: Number(rawData.outstandingAmount ?? (rawData.grossTotal - (rawData.paidAmount || 0))) || 0,
    };

    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 40, size: 'A4' });
      const buffers: Buffer[] = [];

      doc.on('data', (chunk) => buffers.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', (err) => reject(err));

      // 1. Header
      doc.fontSize(18).font('Helvetica-Bold').text(data.hospitalName || 'Hospital', { align: 'left' });
      if (data.hospitalAddress) {
        doc.fontSize(8.5).font('Helvetica').fillColor('#475569').text(data.hospitalAddress, { align: 'left' });
      }
      if (data.hospitalGstin) {
        doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#334155').text(`GSTIN: ${data.hospitalGstin}`, { align: 'left' });
      }
      const docTitle = data.status === 'DRAFT' ? 'PROFORMA ESTIMATE (UNFINALIZED DRAFT)' : 'TAX INVOICE & BILL OF SUPPLY';
      doc.fontSize(9).font('Helvetica').fillColor('#64748b').text(docTitle, { align: 'left' });
      doc.moveDown(0.5);

      // Line
      doc.strokeColor('#cbd5e1').lineWidth(1).moveTo(40, doc.y).lineTo(555, doc.y).stroke();
      doc.moveDown(1);

      // 2. Metadata Box
      const topY = doc.y;
      doc.fontSize(9).font('Helvetica-Bold').fillColor('#0f172a').text('INVOICE TO:', 40, topY);
      doc.font('Helvetica').text(`Patient: ${data.patient?.name}`);
      doc.text(`MRN: ${data.patient?.mrn} | Gender: ${data.patient?.gender}`);
      if (data.patient?.phone) doc.text(`Phone: ${data.patient?.phone}`);

      doc.fontSize(9).font('Helvetica-Bold').text('INVOICE DETAILS:', 340, topY);
      doc.font('Helvetica').text(`Invoice #: ${data.billNumber}`, 340);
      const formattedInvoiceDate = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      }).format(new Date(data.billDate || new Date()));
      doc.text(`Date: ${formattedInvoiceDate}`, 340);
      doc.text(`Bill Type: ${data.billType} | Status: ${data.status}`, 340);

      doc.moveDown(2);

      // 3. Line Items Table Header
      const drawTableHeader = (yPos: number) => {
        doc.rect(40, yPos, 515, 20).fill('#f1f5f9');
        doc.fillColor('#1e293b').font('Helvetica-Bold').fontSize(9);
        doc.text('Item Description', 48, yPos + 5);
        doc.text('Module', 240, yPos + 5);
        doc.text('Qty', 330, yPos + 5, { width: 30, align: 'right' });
        doc.text('Rate', 380, yPos + 5, { width: 60, align: 'right' });
        doc.text('Total', 470, yPos + 5, { width: 75, align: 'right' });
      };

      const tableTop = Math.max(doc.y, topY + 70);
      drawTableHeader(tableTop);

      // Table Rows with automatic pagination
      let currentY = tableTop + 24;
      doc.font('Helvetica').fontSize(9).fillColor('#334155');

      for (const item of data.items || []) {
        const desc = item.serviceName || 'Clinical Service';
        const rowHeight = Math.max(20, doc.heightOfString(desc, { width: 185 }) + 6);
        if (currentY + rowHeight > 710) {
          doc.addPage();
          drawTableHeader(40);
          currentY = 64;
          doc.font('Helvetica').fontSize(9).fillColor('#334155');
        }
        doc.text(desc, 48, currentY, { width: 185 });
        doc.text(item.sourceModule || 'OPD', 240, currentY);
        doc.text(item.quantity.toString(), 330, currentY, { width: 30, align: 'right' });
        doc.text(`Rs. ${item.unitPrice.toFixed(2)}`, 380, currentY, { width: 60, align: 'right' });
        doc.text(`Rs. ${item.lineTotal.toFixed(2)}`, 470, currentY, { width: 75, align: 'right' });

        currentY += rowHeight;
      }

      if (currentY > 640) {
        doc.addPage();
        currentY = 50;
      }

      doc.strokeColor('#e2e8f0').lineWidth(0.5).moveTo(40, currentY).lineTo(555, currentY).stroke();
      currentY += 10;

      // 4. Totals Summary
      const summaryLeft = 350;
      doc.font('Helvetica').fontSize(9).fillColor('#475569');

      doc.text('Subtotal:', summaryLeft, currentY);
      doc.text(`Rs. ${(data.subTotal || 0).toFixed(2)}`, 470, currentY, { width: 75, align: 'right' });
      currentY += 16;

      if (data.discountAmount) {
        doc.text('Total Discount:', summaryLeft, currentY);
        doc.text(`-Rs. ${data.discountAmount.toFixed(2)}`, 470, currentY, { width: 75, align: 'right' });
        currentY += 16;
      }

      if (data.totalTax) {
        const cgst = Number((data.totalTax / 2).toFixed(2));
        const sgst = Number((data.totalTax - cgst).toFixed(2));
        doc.text('Taxes / GST (HSN 3004 — Place of Supply: Intrastate):', summaryLeft, currentY);
        doc.text(`+Rs. ${data.totalTax.toFixed(2)}`, 470, currentY, { width: 75, align: 'right' });
        currentY += 14;
        doc.fontSize(8).fillColor('#64748b');
        doc.text(`CGST: Rs. ${cgst.toFixed(2)} | SGST: Rs. ${sgst.toFixed(2)} | IGST: Rs. 0.00`, summaryLeft, currentY);
        currentY += 14;
        doc.fontSize(9).fillColor('#475569');
      } else {
        doc.fontSize(8).fillColor('#64748b');
        doc.text('Clinical Services (SAC 999311): GST Exempt', summaryLeft, currentY);
        currentY += 14;
        doc.fontSize(9).fillColor('#475569');
      }

      doc.strokeColor('#cbd5e1').lineWidth(0.5).moveTo(summaryLeft, currentY).lineTo(555, currentY).stroke();
      currentY += 6;

      doc.font('Helvetica-Bold').fontSize(11).fillColor('#0f172a');
      doc.text('Gross Total:', summaryLeft, currentY);
      doc.text(`Rs. ${(data.grossTotal || 0).toFixed(2)}`, 470, currentY, { width: 75, align: 'right' });
      currentY += 15;

      doc.font('Helvetica').fontSize(8).fillColor('#475569');
      doc.text(`Amount in Words: ${numberToIndianWords(data.grossTotal || 0)}`, 40, currentY, { width: 320 });
      currentY += 4;

      doc.font('Helvetica').fontSize(9).fillColor('#047857');
      doc.text('Amount Paid:', summaryLeft, currentY);
      doc.text(`Rs. ${(data.paidAmount || 0).toFixed(2)}`, 470, currentY, { width: 75, align: 'right' });
      currentY += 16;

      doc.font('Helvetica-Bold').fontSize(10).fillColor((data.outstandingAmount || 0) > 0 ? '#b91c1c' : '#047857');
      doc.text('Balance Due:', summaryLeft, currentY);
      doc.text(`Rs. ${(data.outstandingAmount || 0).toFixed(2)}`, 470, currentY, { width: 75, align: 'right' });

      // 5. Authorized Signatory & Terms
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#334155').text('Authorized Signatory', 400, 745, {
        align: 'right',
        width: 155,
      });
      doc.font('Helvetica').fontSize(8).fillColor('#64748b').text(data.hospitalName || 'Hospital Billing Desk', 400, 757, {
        align: 'right',
        width: 155,
      });
      doc.fontSize(8).fillColor('#94a3b8').text('This is an electronically generated tax invoice.', 40, 780, {
        align: 'center',
        width: 515,
      });

      doc.end();
    });
  }

  /**
   * Generates a patient payment receipt PDF
   */
  async generateReceiptPdf(rawData: any): Promise<Buffer> {
    const data: ReceiptPdfData = {
      hospitalName: rawData.hospitalName || rawData.bill?.hospital?.name || 'Hospital',
      receiptNumber: rawData.receiptNumber || 'RCPT-000000',
      paymentDate: rawData.paymentDate || rawData.createdAt || new Date(),
      billNumber: rawData.bill?.billNumber || rawData.billNumber || 'N/A',
      patient: {
        mrn: rawData.patient?.mrn || 'N/A',
        name: rawData.patient?.name || `${rawData.patient?.firstName || ''} ${rawData.patient?.lastName || ''}`.trim() || 'Patient',
        phone: rawData.patient?.mobile || '',
      },
      amount: Number(rawData.amount) || 0,
      paymentMethod: rawData.paymentMethod || 'CASH',
      transactionRef: rawData.transactionRef || '',
      cashierName: rawData.receivedBy ? `${rawData.receivedBy.firstName} ${rawData.receivedBy.lastName}` : 'Cashier Desk',
    };

    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 40, size: 'A5', layout: 'portrait' });
      const buffers: Buffer[] = [];

      doc.on('data', (chunk) => buffers.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', (err) => reject(err));

      // Header
      doc.fontSize(15).font('Helvetica-Bold').text(data.hospitalName || 'Hospital', { align: 'center' });
      doc.fontSize(9).font('Helvetica').fillColor('#64748b').text('OFFICIAL PAYMENT RECEIPT', { align: 'center' });
      doc.moveDown(0.5);

      doc.strokeColor('#cbd5e1').lineWidth(1).moveTo(40, doc.y).lineTo(380, doc.y).stroke();
      doc.moveDown(0.8);

      // Receipt Box
      const startY = doc.y;
      doc.rect(40, startY, 340, 160).strokeColor('#e2e8f0').lineWidth(0.5).stroke();

      let rowY = startY + 12;
      const leftCol = 55;
      const rightCol = 220;

      doc.fontSize(8.5).fillColor('#475569');

      doc.text('Receipt Number:', leftCol, rowY);
      doc.font('Helvetica-Bold').fillColor('#0f172a').text(data.receiptNumber, rightCol, rowY);
      doc.font('Helvetica').fillColor('#475569');

      rowY += 18;
      doc.text('Payment Date:', leftCol, rowY);
      doc.text(formatDateTimeIN(data.paymentDate || new Date()), rightCol, rowY);

      rowY += 18;
      doc.text('Patient Name:', leftCol, rowY);
      doc.font('Helvetica-Bold').text(data.patient?.name || 'Patient', rightCol, rowY);
      doc.font('Helvetica');

      rowY += 18;
      doc.text('Patient MRN:', leftCol, rowY);
      doc.text(data.patient?.mrn || 'N/A', rightCol, rowY);

      rowY += 18;
      doc.text('Against Invoice #:', leftCol, rowY);
      doc.text(data.billNumber || 'Direct Settlement', rightCol, rowY);

      rowY += 18;
      doc.text('Payment Mode:', leftCol, rowY);
      doc.text(data.paymentMethod + (data.transactionRef ? ` (${data.transactionRef})` : ''), rightCol, rowY);

      rowY += 24;
      doc.strokeColor('#e2e8f0').lineWidth(0.5).moveTo(45, rowY).lineTo(375, rowY).stroke();

      rowY += 10;
      doc.font('Helvetica-Bold').fontSize(11).fillColor('#047857');
      doc.text('AMOUNT RECEIVED:', leftCol, rowY);
      doc.text(`Rs. ${data.amount.toFixed(2)}`, rightCol, rowY);

      // Sign-off
      doc.fontSize(8).fillColor('#64748b').text(`Received by: ${data.cashierName || 'Cashier Desk'}`, 55, startY + 180);
      doc.text('Thank you for choosing our healthcare services.', 40, startY + 220, { align: 'center', width: 340 });

      doc.end();
    });
  }

  /**
   * Generates a standardized clinical laboratory test report PDF
   */
  async generateLabReportPdf(rawSample: any, rawHospital?: any): Promise<Buffer> {
    const patientObj = rawSample.orderItem?.order?.patient || rawSample.patient || {};
    const doctorObj = rawSample.orderItem?.order?.doctor?.user || rawSample.doctor || {};
    const pathologistObj = rawSample.pathologist || rawSample.verifiedBy || {};

    const data: LabReportPdfData = {
      hospitalName: rawHospital?.name || 'Hospital',
      reportId: rawSample.id || 'REP-001',
      sampleId: rawSample.sampleId || rawSample.sampleNumber || 'LAB-001',
      collectionTime: rawSample.collectionTime || rawSample.createdAt || new Date(),
      verifiedTime: rawSample.validatedAt || rawSample.updatedAt || new Date(),
      patient: {
        mrn: patientObj.mrn || 'N/A',
        name: patientObj.name || `${patientObj.firstName || ''} ${patientObj.lastName || ''}`.trim() || 'Patient',
        gender: patientObj.gender || 'N/A',
      },
      doctorName: `${doctorObj.firstName || ''} ${doctorObj.lastName || ''}`.trim() || undefined,
      specimenType: rawSample.specimenType?.name || rawSample.specimenType || 'Specimen',
      results: (rawSample.results || []).map((r: any) => ({
        // Results store the catalog parameter (or, for free-typed tests, "Name: note" in notes)
        parameterName:
          r.parameter?.name ||
          r.parameterName ||
          (typeof r.parameter === 'string' ? r.parameter : '') ||
          (typeof r.notes === 'string' && r.notes.includes(':') ? r.notes.split(':')[0].trim() : '') ||
          'Analyte',
        value: String(r.value ?? r.numericValue ?? ''),
        unit: r.unit || '',
        referenceRange: r.referenceRange || '',
        flag: r.flag || 'NORMAL',
      })),
      verifiedByName:
        rawSample.status === 'VERIFIED' || rawSample.verifiedBy
          ? `${pathologistObj.firstName || 'Pathologist'} ${pathologistObj.lastName || ''}`.trim()
          : 'Pending Pathologist Verification',
      criticalNotice: (rawSample.results || []).some(
        (r: any) => String(r.flag || '').startsWith('CRITICAL') || r.isCritical
      )
        ? 'Values exceed panic safety thresholds. Attending physician notified.'
        : undefined,
    };

    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 40, size: 'A4' });
      const buffers: Buffer[] = [];

      doc.on('data', (chunk) => buffers.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(buffers)));
      doc.on('error', (err) => reject(err));

      // Header
      doc.fontSize(16).font('Helvetica-Bold').fillColor('#0f172a').text(data.hospitalName || 'Hospital', { align: 'left' });
      doc.fontSize(9).font('Helvetica').fillColor('#64748b').text('DEPARTMENT OF CLINICAL PATHOLOGY & LABORATORY MEDICINE', { align: 'left' });
      doc.moveDown(0.5);

      doc.strokeColor('#cbd5e1').lineWidth(1).moveTo(40, doc.y).lineTo(555, doc.y).stroke();
      doc.moveDown(0.8);

      // Patient & Specimen Info Banner
      const infoY = doc.y;
      doc.rect(40, infoY, 515, 55).fill('#f8fafc');

      doc.fontSize(8.5).font('Helvetica').fillColor('#334155');
      doc.text(`Patient: ${data.patient?.name}`, 50, infoY + 8);
      doc.text(`MRN: ${data.patient?.mrn}`, 50, infoY + 22);
      doc.text(`Gender: ${data.patient?.gender}`, 50, infoY + 36);

      // Print times in Indian Standard Time (dd/mm/yyyy, HH:mm)
      const collDateStr = formatDateTimeIN(data.collectionTime || new Date());
      const verDateStr = formatDateTimeIN(data.verifiedTime || new Date());

      doc.text(`Sample ID: ${data.sampleId}`, 230, infoY + 8);
      doc.text(`Specimen: ${data.specimenType}`, 230, infoY + 22);
      doc.text(`Test: ${rawSample.orderItem?.testName || 'Laboratory Panel'}`, 230, infoY + 36);

      doc.text(`Report ID: ${String(data.reportId).slice(0, 8).toUpperCase()}`, 400, infoY + 8);
      doc.text(`Collected: ${collDateStr}`, 400, infoY + 22);
      doc.text(`Verified: ${rawSample.status === 'VERIFIED' ? verDateStr : 'Pending'}`, 400, infoY + 36);
      if (data.doctorName) doc.text(`Ref Doctor: Dr. ${data.doctorName}`, 50, infoY + 50);

      doc.moveDown(3);

      // Critical Alert Box if applicable
      if (data.criticalNotice) {
        const alertY = doc.y;
        doc.rect(40, alertY, 515, 24).fill('#fee2e2');
        doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#991b1b').text(`CRITICAL ALERT: ${data.criticalNotice}`, 50, alertY + 7);
        doc.moveDown(1.5);
      }

      // Results Table Header
      const tableY = doc.y;
      doc.rect(40, tableY, 515, 20).fill('#e2e8f0');
      doc.fontSize(9).font('Helvetica-Bold').fillColor('#1e293b');
      doc.text('Test Parameter', 50, tableY + 5);
      doc.text('Observed Value', 240, tableY + 5);
      doc.text('Unit', 340, tableY + 5);
      doc.text('Biological Reference Interval', 410, tableY + 5);

      // Results Rows
      let rowY = tableY + 25;
      for (const res of data.results || []) {
        if (rowY > 660) {
          doc.addPage();
          rowY = 50;
        }
        const isAbnormal = res.flag && res.flag !== 'NORMAL';
        doc.font(isAbnormal ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
        doc.fillColor(isAbnormal ? '#b91c1c' : '#1e293b');

        doc.text(res.parameterName, 50, rowY, { width: 180 });
        doc.text(res.value + (isAbnormal ? ` (${res.flag})` : ''), 240, rowY);
        doc.fillColor('#475569').font('Helvetica');
        doc.text(res.unit || '', 340, rowY);
        doc.text(res.referenceRange || '', 410, rowY);

        rowY += 22;
      }

      doc.strokeColor('#e2e8f0').lineWidth(0.5).moveTo(40, rowY).lineTo(555, rowY).stroke();

      // Signature & Validation Block
      const sigY = 700;
      doc.strokeColor('#cbd5e1').lineWidth(0.8).moveTo(400, sigY).lineTo(540, sigY).stroke();
      doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#0f172a').text(data.verifiedByName || 'Consultant Pathologist', 400, sigY + 5);
      doc.font('Helvetica').fontSize(7.5).fillColor('#64748b').text('Authorized Signatory / Lab Director', 400, sigY + 16);

      doc.fontSize(7.5).fillColor('#94a3b8').text('End of laboratory report. Clinically correlate results with patient symptoms.', 40, 780, {
        align: 'center',
        width: 515,
      });

      doc.end();
    });
  }
}

export const pdfService = new PdfService();
