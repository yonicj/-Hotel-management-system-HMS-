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

async function loginAs(page: Page, email: string, password = 'Admin@1234') {
  await page.goto('/login');
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', password);
  await page.click('button[type="submit"]');
  await page.waitForURL('**/dashboard', { timeout: 15000 });
}

test.describe('Phase 6 End-to-End Verification: Billing, Taxes, Invoices, Credit Notes, Refunds & Cashier Shift', () => {
  test.describe.configure({ timeout: 90000 });

  let hotelId: string;
  let floorId: string;
  let suiteTypeId: string;
  let room601Id: string;
  let room602Id: string;
  let laundryServiceId: string;
  let receptionistId: string;
  let accountantId: string;
  let checkInDate: string;
  let checkOutDate: string;
  let openDepositFolioId: string;

  test.beforeAll(async () => {
    const todayStr = getHotelTodayStr();
    checkInDate = addDays(todayStr, -2);
    checkOutDate = todayStr;

    const hotel = await prisma.hotel.findFirstOrThrow();
    hotelId = hotel.id;

    await prisma.hotel.update({
      where: { id: hotelId },
      data: { taxInclusivePricing: false, city: 'Addis Ababa' },
    });

    // Ensure Addis Ababa default tax rules exist (Lodging 5% ROOM_ONLY, VAT 15% ALL_CHARGES)
    const defaultRules = [
      { code: 'LODGING_TAX', name: 'Lodging Tax', rate: '0.0500', appliesTo: 'ROOM_ONLY', sortOrder: 1, isActive: true },
      { code: 'VAT', name: 'VAT', rate: '0.1500', appliesTo: 'ALL_CHARGES', sortOrder: 2, isActive: true },
      { code: 'SERVICE_CHARGE', name: 'Service Charge', rate: '0.0000', appliesTo: 'ALL_CHARGES', sortOrder: 3, isActive: false },
      { code: 'TOURISM_LEVY', name: 'Tourism Levy', rate: '0.0000', appliesTo: 'ROOM_ONLY', sortOrder: 4, isActive: false },
    ];
    for (const rule of defaultRules) {
      const existing = await prisma.taxRule.findFirst({ where: { hotelId, code: rule.code } });
      if (existing) {
        await prisma.taxRule.update({
          where: { id: existing.id },
          data: {
            name: rule.name,
            rate: rule.rate,
            appliesTo: rule.appliesTo,
            sortOrder: rule.sortOrder,
            isActive: rule.isActive,
          },
        });
      } else {
        await prisma.taxRule.create({
          data: {
            hotelId,
            code: rule.code,
            name: rule.name,
            rate: rule.rate,
            appliesTo: rule.appliesTo,
            baseIncludesPriorTaxes: false,
            sortOrder: rule.sortOrder,
            isActive: rule.isActive,
          },
        });
      }
    }

    const [receptionist, accountant] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { email: 'receptionist@grandhotel.com' } }),
      prisma.user.findUniqueOrThrow({ where: { email: 'accountant@grandhotel.com' } }),
    ]);
    receptionistId = receptionist.id;
    accountantId = accountant.id;

    // Make sure Accountant starts with NO open shift so Playwright exercises opening & closing it
    await prisma.cashierShift.updateMany({
      where: { hotelId, userId: accountantId, status: 'OPEN' },
      data: { status: 'CLOSED', closedAt: new Date(), actualCash: 0, expectedCash: 0, variance: 0 },
    });

    const floor = await prisma.floor.upsert({
      where: { hotelId_floorNumber: { hotelId, floorNumber: 6 } },
      update: {},
      create: { hotelId, floorNumber: 6, name: 'Finance Wing 6' },
    });
    floorId = floor.id;

    const existingType = await prisma.roomType.findFirst({
      where: { hotelId, name: 'Phase6 Taxed Suite 3000' },
    });
    const suiteType =
      existingType ||
      (await prisma.roomType.create({
        data: {
          hotelId,
          name: 'Phase6 Taxed Suite 3000',
          description: '2-night @ 3,000 ETB Phase 6 E2E suite',
          baseRate: 3000,
          maxOccupancy: 3,
        },
      }));
    suiteTypeId = suiteType.id;

    const room601 = await prisma.room.create({
      data: { hotelId, roomTypeId: suiteTypeId, floorId, roomNumber: '601', status: 'AVAILABLE' },
    });
    const room602 = await prisma.room.create({
      data: { hotelId, roomTypeId: suiteTypeId, floorId, roomNumber: '602', status: 'AVAILABLE' },
    });
    room601Id = room601.id;
    room602Id = room602.id;

    const laundry = await prisma.service.create({
      data: {
        hotelId,
        name: 'Laundry Express',
        category: 'LAUNDRY',
        unitPrice: 100,
        isTaxable: true,
        isActive: true,
      },
    });
    laundryServiceId = laundry.id;

    const guest1 = await prisma.guest.create({
      data: {
        firstName: 'Mekdes',
        lastName: 'Alemu',
        phone: '+251911601601',
        idType: 'PASSPORT',
        idNumber: 'EP601601',
        nationality: 'Ethiopian',
      },
    });

    await prisma.reservation.create({
      data: {
        hotelId,
        roomTypeId: suiteTypeId,
        roomId: room601Id,
        confirmationNumber: 'RES-E2E-601',
        checkInDate: new Date(`${checkInDate}T00:00:00.000Z`),
        checkOutDate: new Date(`${checkOutDate}T00:00:00.000Z`),
        adults: 1,
        children: 0,
        totalAmount: 6000,
        status: 'CONFIRMED',
        source: 'PHONE',
        createdBy: receptionistId,
        reservationGuests: {
          create: { guestId: guest1.id, isPrimary: true },
        },
      },
    });

    // Second reservation with an OPEN folio & COMPLETED cash deposit so Accountant can issue a CASH refund
    const futureIn = addDays(todayStr, 3);
    const futureOut = addDays(todayStr, 5);
    const guest2 = await prisma.guest.create({
      data: {
        firstName: 'Bereket',
        lastName: 'Teshome',
        phone: '+251911602602',
        idType: 'PASSPORT',
        idNumber: 'EP602602',
        nationality: 'Ethiopian',
      },
    });

    const res2 = await prisma.reservation.create({
      data: {
        hotelId,
        roomTypeId: suiteTypeId,
        roomId: room602Id,
        confirmationNumber: 'RES-E2E-602',
        checkInDate: new Date(`${futureIn}T00:00:00.000Z`),
        checkOutDate: new Date(`${futureOut}T00:00:00.000Z`),
        adults: 1,
        children: 0,
        totalAmount: 6000,
        status: 'CONFIRMED',
        source: 'WALK_IN',
        createdBy: receptionistId,
        reservationGuests: {
          create: { guestId: guest2.id, isPrimary: true },
        },
        folios: {
          create: {
            folioNumber: 'FOL-RES-E2E-602',
            status: 'OPEN',
          },
        },
      },
      include: { folios: true },
    });
    openDepositFolioId = res2.folios[0].id;

    await prisma.payment.create({
      data: {
        folioId: openDepositFolioId,
        reservationId: res2.id,
        amount: 1000,
        method: 'CASH',
        status: 'COMPLETED',
        processedBy: receptionistId,
      },
    });
  });

  test('Receptionist checks in, orders laundry, pays by Telebirr (rejecting missing ref), checks out; Accountant invoices, enters fiscal receipt, issues credit note, refunds & closes shift with 50 ETB variance', async ({
    browser,
  }) => {
    const receptionistContext = await browser.newContext();
    const page = await receptionistContext.newPage();
    // ─── PART 1: RECEPTIONIST FLOW ─────────────────────────────────────────────
    await loginAs(page, 'receptionist@grandhotel.com');
    await page.click('aside a[href="/front-desk"]');
    await page.waitForURL('**/front-desk', { timeout: 15000 });

    // Check in RES-E2E-601 (2 nights @ 3,000 ETB)
    const arrivalDateInput = page.locator('input[type="date"]').first();
    await arrivalDateInput.fill(checkInDate);

    const arrivalRow = page.locator('tr', { hasText: 'RES-E2E-601' });
    await expect(arrivalRow).toBeVisible({ timeout: 10000 });
    await arrivalRow.locator('button:has-text("Check In")').click();

    const checkInDialog = page.getByRole('dialog');
    await checkInDialog.locator('button:has-text("Complete Check-In")').click();
    await expect(page.getByText('Check-In Complete', { exact: true })).toBeVisible({
      timeout: 10000,
    });

    // Open Room 601 from In-House
    await page.click('#front-desk-tab-in-house');
    const inHouseRow = page.locator('tr', { hasText: 'RES-E2E-601' });
    await expect(inHouseRow).toBeVisible({ timeout: 10000 });
    await inHouseRow.locator('button:has-text("Manage Stay")').click();

    const stayDialog = page.getByRole('dialog');
    await expect(stayDialog).toContainText('Room 601');

    // Order Laundry Express (100.00 ETB) via Service-Order Picker
    const serviceSelect = stayDialog.locator('select[aria-label="Select catalogue service"]');
    await serviceSelect.selectOption(laundryServiceId);
    await stayDialog.locator('button:has-text("Post Order")').click();
    await expect(stayDialog).toContainText('Laundry Express', { timeout: 10000 });
    await expect(stayDialog).toContainText('VAT (15%)');

    // Attempt Check-Out -> catch-up posts night 2 => Balance Due: 7,315.00 ETB
    await stayDialog.locator('button[role="tab"]:has-text("Check Out")').click();
    await stayDialog.locator('button:has-text("Complete Check-Out")').click();
    await expect(stayDialog).toContainText('Balance Due: 7,315.00 ETB', { timeout: 10000 });

    // Pay by Telebirr: verify missing reference disables submit, then pay with reference
    await stayDialog.locator('button:has-text("Go to Folio & Take Payment")').click();
    const takePaymentForm = stayDialog.locator('form').nth(1);
    await takePaymentForm.locator('select').selectOption('TELEBIRR');
    await takePaymentForm.locator('input[placeholder="Amount (ETB)"]').fill('7315');

    const recordPaymentBtn = takePaymentForm.locator('button:has-text("Record Payment")');
    await expect(recordPaymentBtn).toBeDisabled();

    await takePaymentForm
      .locator('input[placeholder*="Reference number"]')
      .fill('TB-E2E-7315');
    await expect(recordPaymentBtn).toBeEnabled();
    await recordPaymentBtn.click();
    await expect(page.getByText('Payment Recorded', { exact: true })).toBeVisible({
      timeout: 10000,
    });

    // Close stay drawer briefly, verify Receptionist CANNOT see Reverse or Refund on OPEN folio & payments
    await stayDialog.locator('button[aria-label="Close drawer"]').click();

    await page.click('aside a[href="/folios"]');
    await page.waitForURL('**/folios', { timeout: 15000 });
    await page.locator('button', { hasText: 'FOL-RES-E2E-601' }).first().click();
    await expect(page.locator('h2:has-text("FOL-RES-E2E-601")')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('button:has-text("Reverse")')).toHaveCount(0);
    await expect(page.locator('button:has-text("Refund")')).toHaveCount(0);

    // Return to Front Desk and complete Check-Out of Room 601
    await page.click('aside a[href="/front-desk"]');
    await page.waitForURL('**/front-desk', { timeout: 15000 });
    await page.click('#front-desk-tab-in-house');
    await page.locator('tr', { hasText: 'RES-E2E-601' }).locator('button:has-text("Manage Stay")').click();
    const stayDialogAfterPay = page.getByRole('dialog');
    await stayDialogAfterPay.locator('button[role="tab"]:has-text("Check Out")').click();
    await stayDialogAfterPay.locator('button:has-text("Complete Check-Out")').click();
    await expect(page.getByText('Check-Out Complete', { exact: true })).toBeVisible({
      timeout: 10000,
    });

    // Sign out Receptionist and start clean Accountant session
    await page.click('aside button:has-text("Sign Out")');
    await page.waitForURL('**/login', { timeout: 15000 });
    await receptionistContext.close();

    const accountantContext = await browser.newContext();
    const acctPage = await accountantContext.newPage();

    // ─── PART 2: ACCOUNTANT FLOW ───────────────────────────────────────────────
    await loginAs(acctPage, 'accountant@grandhotel.com');

    // Open FOL-RES-E2E-601 and issue Official Invoice
    await acctPage.click('aside a[href="/folios"]');
    await acctPage.waitForURL('**/folios', { timeout: 15000 });
    await acctPage.locator('button', { hasText: 'FOL-RES-E2E-601' }).first().click();
    await expect(acctPage.locator('h2:has-text("FOL-RES-E2E-601")')).toBeVisible({ timeout: 10000 });

    await acctPage.click('button:has-text("Issue Invoice")');
    const issueDrawer = acctPage.getByRole('dialog');
    await issueDrawer.locator('button:has-text("Issue Official Invoice")').click();
    await acctPage.waitForURL('**/invoices/**', { timeout: 15000 });

    // Verify invoice amounts (Lodging Tax 300.00, VAT 915.00, Total 7,315.00)
    await expect(acctPage.locator('article')).toContainText('300.00 ETB');
    await expect(acctPage.locator('article')).toContainText('915.00 ETB');
    await expect(acctPage.locator('article')).toContainText('7,315.00 ETB');

    // Enter Fiscal Receipt Number and lock it permanently
    await acctPage.fill('input[aria-label="Fiscal Receipt Number"]', 'FS-E2E-601');
    await acctPage.click('button:has-text("Save & Lock Fiscal Fields")');
    await expect(acctPage.locator('text=Locked after save')).toBeVisible({ timeout: 10000 });
    await expect(acctPage.locator('input[aria-label="Fiscal Receipt Number"]')).toHaveCount(0);
    await expect(acctPage.locator('text=FS-E2E-601').first()).toBeVisible();

    // Issue Credit Note from Invoice page
    await acctPage.click('button:has-text("Issue Credit Note")');
    const cnDialog = acctPage.getByRole('dialog');
    await cnDialog.locator('#cn-reason').fill('Goodwill laundry & stay credit adjustment');
    await cnDialog.locator('button[type="submit"]:has-text("Issue Credit Note")').click();
    await acctPage.waitForURL('**/invoices/**', { timeout: 15000 });
    await expect(acctPage.locator('article')).toContainText('Credit Note', { timeout: 10000 });
    await expect(acctPage.locator('article')).toContainText('CN-');

    // Open Cashier Shift with 500.00 ETB float
    await acctPage.click('aside a[href="/cashier"]');
    await acctPage.waitForURL('**/cashier', { timeout: 15000 });
    await acctPage.fill('#open-float', '500');
    await acctPage.click('button:has-text("Open Cashier Shift")');
    await expect(acctPage.locator('text=Active Cashier Shift')).toBeVisible({ timeout: 10000 });

    // Record a 100.00 ETB CASH refund on OPEN deposit folio FOL-RES-E2E-602
    await acctPage.click('aside a[href="/payments"]');
    await acctPage.waitForURL('**/payments', { timeout: 15000 });
    const depositPaymentRow = acctPage.locator('tr', { hasText: 'FOL-RES-E2E-602' }).first();
    await expect(depositPaymentRow).toBeVisible({ timeout: 10000 });
    await depositPaymentRow.locator('button:has-text("Refund")').click();

    const refundDialog = acctPage.getByRole('dialog');
    await refundDialog.locator('#ledger-ref-amt').fill('100');
    await refundDialog.locator('#ledger-ref-reason').fill('Partial deposit refund E2E');
    await refundDialog.locator('button:has-text("Confirm Refund")').click();
    await expect(acctPage.getByText('Refund Recorded', { exact: true })).toBeVisible({
      timeout: 10000,
    });

    // Close Cashier Shift with deliberate 50 ETB variance (Expected = 400.00, Actual = 450.00 => +50.00 ETB)
    await acctPage.click('aside a[href="/cashier"]');
    await acctPage.waitForURL('**/cashier', { timeout: 15000 });
    await expect(acctPage.locator('text=400.00 ETB').first()).toBeVisible({ timeout: 10000 });

    await acctPage.fill('#close-actual-cash', '450');
    await acctPage.fill('#close-notes', 'Deliberate 50 ETB E2E variance check');
    await expect(acctPage.locator('text=Variance: +50.00 ETB')).toBeVisible();
    await acctPage.click('button:has-text("Close Cashier Shift")');

    const closeShiftDialog = acctPage.getByRole('dialog');
    await closeShiftDialog.locator('button:has-text("Confirm & Lock Shift")').click();
    await expect(acctPage.getByText('Shift Closed', { exact: true })).toBeVisible({
      timeout: 10000,
    });
    await expect(
      acctPage.locator('tr', { hasText: 'Deliberate 50 ETB E2E variance check' })
    ).toContainText('+50.00 ETB');

    await accountantContext.close();
  });
});
