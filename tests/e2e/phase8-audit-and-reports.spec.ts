import { test, expect, Page } from '@playwright/test';

const e2eDatabaseUrl =
  process.env.DATABASE_URL_E2E ||
  'postgresql://hms_admin:hms_secure_pass@localhost:5432/hms_e2e?schema=public';
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = e2eDatabaseUrl;
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { prisma } = require('../../apps/api/dist/config/database');

function getHotelTodayStr(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Addis_Ababa',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  const d = parts.find((p) => p.type === 'day')?.value;
  return `${y}-${m}-${d}`;
}

function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function fmtEtb(amount: number): string {
  return `${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ETB`;
}

async function loginAs(page: Page, email: string, password = 'Admin@1234') {
  await page.goto('/login');
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForURL('**/dashboard', { timeout: 15000 });
}

test.describe('Phase 8 & 9 E2E Verification: Night Audit Twice, Tax Report Reconciliation & Role Access', () => {
  test.describe.configure({ timeout: 90000 });

  let hotelId: string;
  let todayStr: string;
  let tomorrowStr: string;
  let nightAuditFolioId: string;

  test.beforeAll(async () => {
    todayStr = getHotelTodayStr();
    tomorrowStr = addDays(todayStr, 1);

    const hotel = await prisma.hotel.findFirstOrThrow();
    hotelId = hotel.id;

    await prisma.hotel.update({
      where: { id: hotelId },
      data: { city: 'Addis Ababa', taxInclusivePricing: false },
    });

    // Ensure a Floor & RoomType & Room 801 + Guest + CHECKED_IN stay with OPEN folio exist for today's night audit
    const floor = await prisma.floor.findFirstOrThrow({ where: { hotelId } });
    const rt = await prisma.roomType.upsert({
      where: { id: 'rt-e2e-phase8-2000' },
      update: { baseRate: 2000 },
      create: {
        id: 'rt-e2e-phase8-2000',
        hotelId,
        name: 'Audit Test Suite',
        description: 'Suite for night audit E2E',
        baseRate: 2000,
        maxOccupancy: 2,
        amenities: ['WiFi'],
      },
    });
    const room = await prisma.room.upsert({
      where: { hotelId_roomNumber: { hotelId, roomNumber: '801' } },
      update: { status: 'OCCUPIED', roomTypeId: rt.id, floorId: floor.id },
      create: {
        hotelId,
        floorId: floor.id,
        roomTypeId: rt.id,
        roomNumber: '801',
        status: 'OCCUPIED',
      },
    });
    const guest = await prisma.guest.upsert({
      where: { id: 'guest-e2e-phase8-801' },
      update: {},
      create: {
        id: 'guest-e2e-phase8-801',
        firstName: 'Yonas',
        lastName: 'NightAudit',
        phone: '+251911801801',
        idType: 'PASSPORT',
        idNumber: 'EP-NA-801',
        nationality: 'Ethiopian',
      },
    });

    const mgr = await prisma.user.findUniqueOrThrow({
      where: { email: 'manager@grandhotel.com' },
    });

    // Ensure earlier E2E specs' CHECKED_IN reservations (e.g. Phase 7 RES-E2E-742) have an OPEN folio
    const checkedInWithoutOpenFolio = await prisma.reservation.findMany({
      where: {
        hotelId,
        status: 'CHECKED_IN',
        folios: { none: { status: 'OPEN' } },
      },
      select: { id: true, confirmationNumber: true },
    });
    for (const r of checkedInWithoutOpenFolio) {
      await prisma.folio.create({
        data: {
          reservationId: r.id,
          folioNumber: `FOL-${r.confirmationNumber}`,
          status: 'OPEN',
        },
      });
    }

    const existingRes = await prisma.reservation.findUnique({
      where: { confirmationNumber: 'RES-E2E-801' },
      include: { folios: true },
    });

    if (existingRes && existingRes.folios[0]) {
      nightAuditFolioId = existingRes.folios[0].id;
    } else {
      const res = await prisma.reservation.create({
        data: {
          hotelId,
          roomTypeId: rt.id,
          roomId: room.id,
          confirmationNumber: 'RES-E2E-801',
          checkInDate: new Date(`${todayStr}T00:00:00.000Z`),
          checkOutDate: new Date(`${tomorrowStr}T00:00:00.000Z`),
          actualCheckIn: new Date(),
          status: 'CHECKED_IN',
          source: 'WALK_IN',
          totalAmount: 2000,
          createdBy: mgr.id,
          reservationGuests: {
            create: { guestId: guest.id, isPrimary: true },
          },
        },
      });

      const folio = await prisma.folio.create({
        data: {
          reservationId: res.id,
          folioNumber: 'FOL-RES-E2E-801',
          status: 'OPEN',
        },
      });
      nightAuditFolioId = folio.id;
    }
  });

  test('1. Runs night audit twice from UI (posts once) and reconciles Tax & VAT report against issued invoices', async ({
    browser,
  }) => {
    const acctCtx = await browser.newContext();
    const page = await acctCtx.newPage();

    await loginAs(page, 'accountant@grandhotel.com');

    // Accountant dashboard shows Open Balances & Open Cashier Shifts + Night Audit link
    await expect(page.locator('text=Open Guest & Post-Checkout Balances')).toBeVisible({
      timeout: 10000,
    });
    await expect(page.locator('text=Open Cashier Shifts')).toBeVisible();

    // Navigate to Night Audit screen
    await page.click('aside a[href="/night-audit"]');
    await page.waitForURL('**/night-audit', { timeout: 15000 });
    await expect(page.locator('h1:has-text("Night Audit")')).toBeVisible();
    await expect(page.locator('text=Pre-Audit Checks')).toBeVisible();

    // Verify 0 folio charges before first run
    const chargesBefore = await prisma.folioCharge.count({
      where: { folioId: nightAuditFolioId },
    });
    expect(chargesBefore).toBe(0);

    // Run Night Audit #1 from UI
    await page.click(`button:has-text("Run Night Audit (${todayStr})")`);
    await expect(page.getByText('Night Audit Complete', { exact: true })).toBeVisible({
      timeout: 15000,
    });
    await expect(page.locator(`text=Audit Run Summary — ${todayStr}`)).toBeVisible();

    const chargesAfterRun1 = await prisma.folioCharge.findMany({
      where: { folioId: nightAuditFolioId },
    });
    // 1 ROOM_RATE (2000) + 2 TAX lines (100 Lodging + 300 VAT) = 3 rows
    expect(chargesAfterRun1).toHaveLength(3);
    expect(chargesAfterRun1.filter((c: any) => c.chargeType === 'ROOM_RATE')).toHaveLength(1);

    // Run Night Audit #2 from UI -> returns stored COMPLETED summary & posts NOTHING new
    await page.click(`button:has-text("Re-Run / Verify (${todayStr})")`);
    await expect(page.getByText('Night Audit Complete', { exact: true })).toBeVisible({
      timeout: 15000,
    });

    const chargesAfterRun2 = await prisma.folioCharge.count({
      where: { folioId: nightAuditFolioId },
    });
    expect(chargesAfterRun2).toBe(3);

    // Compute exact sum of issued invoices + credit notes in hms_e2e (including Phase 6.8 invoices)
    const invoices = await prisma.invoice.findMany({
      where: { hotelId },
      select: {
        type: true,
        subtotal: true,
        lodgingTaxAmount: true,
        vatAmount: true,
        otherTaxAmount: true,
        totalAmount: true,
      },
    });
    const invCount = invoices.filter((i: any) => i.type === 'INVOICE').length;
    const cnCount = invoices.filter((i: any) => i.type === 'CREDIT_NOTE').length;
    const expectedSubtotal = invoices.reduce((s: number, i: any) => s + Number(i.subtotal), 0);
    const expectedTotalTax = invoices.reduce(
      (s: number, i: any) =>
        s + Number(i.lodgingTaxAmount) + Number(i.vatAmount) + Number(i.otherTaxAmount),
      0
    );
    const expectedGrandTotal = invoices.reduce((s: number, i: any) => s + Number(i.totalAmount), 0);

    // Navigate to Reports -> Occupancy & Revenue + Tax & VAT
    await page.click('aside a[href="/reports"]');
    await page.waitForURL('**/reports', { timeout: 15000 });
    await expect(page.getByTestId('report-definitions')).toBeVisible();
    await expect(page.getByTestId('report-definitions')).toContainText('Occupancy %');
    await expect(page.getByTestId('report-definitions')).toContainText('ADR');
    await expect(page.getByTestId('report-definitions')).toContainText('RevPAR');

    // Open Tax & VAT tab and verify reconciliation to the cent against issued invoices (from 6.8 + any prior runs)
    await page.click('button:has-text("Tax & VAT")');
    await expect(
      page.locator('text=Reconciled to the cent: Invoice lines match issued invoices and credit notes.')
    ).toBeVisible({ timeout: 10000 });
    await expect(page.locator(`text=${invCount} Invoices / ${cnCount} Credit Notes`)).toBeVisible();
    await expect(page.locator(`text=${fmtEtb(expectedSubtotal)}`).first()).toBeVisible();
    await expect(page.locator(`text=${fmtEtb(expectedTotalTax)}`).first()).toBeVisible();
    await expect(page.locator(`text=Gross ${fmtEtb(expectedGrandTotal)}`)).toBeVisible();

    // Check remaining tabs (Visitor Register + Cashier Shifts + Balances)
    await page.click('button:has-text("Visitor Register")');
    await expect(page.locator('button:has-text("Print Register")')).toBeVisible();
    await expect(page.locator('text=Masked IDs (Last 3 Visible)')).toBeVisible();

    await page.click('button:has-text("Cashier Shifts")');
    await expect(page.locator('text=Cash Counts Reconciliation by Shift')).toBeVisible();

    await page.click('button:has-text("Balances")');
    await expect(page.locator('text=In-House Guests With Open Balance')).toBeVisible();

    await acctCtx.close();
  });

  test('2. Enforces role access: Housekeeper and Receptionist cannot open Reports; only Super Admin sees Audit Logs', async ({
    browser,
  }) => {
    // A. Housekeeper: sees only tasks on dashboard, no Reports/Audit Logs in sidebar, blocked on direct navigation
    const hkCtx = await browser.newContext();
    const hkPage = await hkCtx.newPage();
    await loginAs(hkPage, 'housekeeper@grandhotel.com');
    await expect(hkPage.locator('h1:has-text("Housekeeper Workspace")')).toBeVisible();
    await expect(hkPage.locator('aside a[href="/reports"]')).toHaveCount(0);
    await expect(hkPage.locator('aside a[href="/audit-logs"]')).toHaveCount(0);

    await hkPage.goto('/reports');
    await expect(hkPage.locator('text=Reports Access Restricted')).toBeVisible({ timeout: 10000 });
    await hkPage.goto('/audit-logs');
    await expect(hkPage.locator('text=Super Admin Access Required')).toBeVisible({ timeout: 10000 });
    await hkCtx.close();

    // B. Receptionist: cannot open Reports or Audit Logs
    const recCtx = await browser.newContext();
    const recPage = await recCtx.newPage();
    await loginAs(recPage, 'receptionist@grandhotel.com');
    await expect(recPage.locator('aside a[href="/reports"]')).toHaveCount(0);
    await expect(recPage.locator('aside a[href="/audit-logs"]')).toHaveCount(0);

    await recPage.goto('/reports');
    await expect(recPage.locator('text=Reports Access Restricted')).toBeVisible({ timeout: 10000 });
    await recPage.goto('/audit-logs');
    await expect(recPage.locator('text=Super Admin Access Required')).toBeVisible({ timeout: 10000 });
    await recCtx.close();

    // C. Hotel Manager: CAN open Reports, CANNOT open Audit Logs
    const mgrCtx = await browser.newContext();
    const mgrPage = await mgrCtx.newPage();
    await loginAs(mgrPage, 'manager@grandhotel.com');
    await expect(mgrPage.locator('aside a[href="/reports"]')).toHaveCount(1);
    await expect(mgrPage.locator('aside a[href="/audit-logs"]')).toHaveCount(0);
    await mgrPage.goto('/audit-logs');
    await expect(mgrPage.locator('text=Super Admin Access Required')).toBeVisible({ timeout: 10000 });
    await mgrCtx.close();

    // D. Super Admin: sees Audit Logs in sidebar, loads entries, and expands before/after diff
    const adminCtx = await browser.newContext();
    const adminPage = await adminCtx.newPage();
    await loginAs(adminPage, 'admin@grandhotel.com');
    await expect(adminPage.locator('aside a[href="/audit-logs"]')).toHaveCount(1);
    await adminPage.click('aside a[href="/audit-logs"]');
    await adminPage.waitForURL('**/audit-logs', { timeout: 15000 });
    await expect(adminPage.locator('h1:has-text("Immutable Audit Trail")')).toBeVisible();

    const firstRow = adminPage.locator('tbody tr').first();
    await expect(firstRow).toBeVisible({ timeout: 10000 });
    await firstRow.click();
    await expect(adminPage.locator('text=Raw Before JSON')).toBeVisible({ timeout: 5000 });
    await expect(adminPage.locator('text=Raw After JSON')).toBeVisible();
    await adminCtx.close();
  });
});
