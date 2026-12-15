import { test, expect, Page } from '@playwright/test';

const e2eDatabaseUrl =
  process.env.DATABASE_URL_E2E ||
  'postgresql://hms_admin:hms_secure_pass@localhost:5432/hms_e2e?schema=public';
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = e2eDatabaseUrl;
}

// Import initialized prisma instance from backend build output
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
  await page.click('aside a[href="/front-desk"]');
  await page.waitForURL('**/front-desk', { timeout: 15000 });
  await expect(page.locator('h1')).toContainText('Front Desk Operations');
}

test.describe('Phase 5 End-to-End Verification: Front Desk, Socket Sync, Overrides & Extensions', () => {
  test.describe.configure({ timeout: 60000 });

  let hotelId: string;
  let floorId: string;
  let suiteTypeId: string;
  let receptionistUserId: string;
  let todayStr: string;

  test.beforeAll(async () => {
    todayStr = getHotelTodayStr();

    const hotel = await prisma.hotel.findFirstOrThrow();
    hotelId = hotel.id;

    const receptionist = await prisma.user.findUniqueOrThrow({
      where: { email: 'receptionist@grandhotel.com' },
    });
    receptionistUserId = receptionist.id;

    const existingShift = await prisma.cashierShift.findFirst({
      where: { hotelId, userId: receptionistUserId, status: 'OPEN' },
    });
    if (!existingShift) {
      await prisma.cashierShift.create({
        data: {
          hotelId,
          userId: receptionistUserId,
          openingFloat: 500,
          status: 'OPEN',
        },
      });
    }

    const floor = await prisma.floor.upsert({
      where: {
        hotelId_floorNumber: { hotelId, floorNumber: 5 },
      },
      update: {},
      create: {
        hotelId,
        floorNumber: 5,
        name: 'Executive Wing 5',
      },
    });
    floorId = floor.id;

    const existingType = await prisma.roomType.findFirst({
      where: { hotelId, name: 'Executive Suite 3000' },
    });
    const suiteType =
      existingType ||
      (await prisma.roomType.create({
        data: {
          hotelId,
          name: 'Executive Suite 3000',
          description: 'Phase 5 E2E 3,000 ETB suite',
          baseRate: 3000,
          maxOccupancy: 3,
        },
      }));
    suiteTypeId = suiteType.id;
  });

  test('1-3: Live two-page Room Rack sync (AVAILABLE -> OCCUPIED -> DIRTY), 3-night check-in, Laundry charge, BALANCE_DUE catch-up, payment, and checkout', async ({
    browser,
  }) => {
    const checkInDate = addDays(todayStr, -3);
    const checkOutDate = todayStr;

    const room501 = await prisma.room.create({
      data: {
        hotelId,
        roomTypeId: suiteTypeId,
        floorId,
        roomNumber: '501',
        status: 'AVAILABLE',
      },
    });

    const guest = await prisma.guest.create({
      data: {
        firstName: 'Selamawit',
        lastName: 'Tadesse',
        phone: '+251911550501',
        idType: null,
        idNumber: null,
        nationality: null,
      },
    });

    const reservation = await prisma.reservation.create({
      data: {
        hotelId,
        roomTypeId: suiteTypeId,
        roomId: room501.id,
        confirmationNumber: 'RES-E2E-501',
        checkInDate: new Date(`${checkInDate}T00:00:00.000Z`),
        checkOutDate: new Date(`${checkOutDate}T00:00:00.000Z`),
        adults: 1,
        children: 0,
        totalAmount: 9000,
        status: 'CONFIRMED',
        source: 'PHONE',
        createdBy: receptionistUserId,
        reservationGuests: {
          create: {
            guestId: guest.id,
            isPrimary: true,
          },
        },
      },
    });

    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    try {
      // Login both pages as Receptionist
      await loginAs(pageA, 'receptionist@grandhotel.com');
      await loginAs(pageB, 'receptionist@grandhotel.com');

      // Page A watches the Room Rack and must NEVER reload
      await pageA.click('#front-desk-tab-room-rack');
      await expect(pageA.locator('text=Live Room Sync')).toBeVisible({ timeout: 10000 });

      const room501CardOnA = pageA.locator('button', { hasText: 'Room 501' }).first();
      await expect(room501CardOnA).toBeVisible({ timeout: 10000 });
      await expect(room501CardOnA).toContainText('Available');

      let pageAReloaded = false;
      pageA.on('load', () => {
        pageAReloaded = true;
      });

      // Page B filters Arrivals to checkInDate (today - 3) and opens Check-In Drawer
      const arrivalDateInput = pageB.locator('input[type="date"]').first();
      await arrivalDateInput.fill(checkInDate);

      const arrivalRow = pageB.locator('tr', { hasText: 'RES-E2E-501' });
      await expect(arrivalRow).toBeVisible({ timeout: 10000 });
      await arrivalRow.locator('button:has-text("Check In")').click();

      const checkInDialog = pageB.getByRole('dialog');
      await expect(checkInDialog).toContainText('Guest Check-In');

      // Check-In button must stay disabled until ID Type, ID Number, and Nationality are entered
      const completeCheckInBtn = checkInDialog.locator('button:has-text("Complete Check-In")');
      await expect(completeCheckInBtn).toBeDisabled();

      await checkInDialog.locator('#checkin-id-type').selectOption('PASSPORT');
      await checkInDialog.locator('#checkin-id-number').fill('EP554433');
      await checkInDialog.locator('#checkin-nationality').fill('Ethiopian');
      await expect(completeCheckInBtn).toBeEnabled();

      await completeCheckInBtn.click();
      await expect(pageB.getByText('Check-In Complete', { exact: true })).toBeVisible({
        timeout: 10000,
      });

      // Assert Page A automatically updates Room 501 to Occupied WITHOUT reload
      await expect(room501CardOnA).toContainText('Occupied', { timeout: 10000 });
      expect(pageAReloaded).toBe(false);

      // Page B opens Room 501 stay from In-house tab
      await pageB.click('#front-desk-tab-in-house');
      const inHouseRow = pageB.locator('tr', { hasText: 'RES-E2E-501' });
      await expect(inHouseRow).toBeVisible({ timeout: 10000 });
      await inHouseRow.locator('button:has-text("Manage Stay")').click();

      const stayDialog = pageB.getByRole('dialog');
      await expect(stayDialog).toContainText('Room 501');

      // Folio already shows 1 room night (3,000.00 ETB)
      await expect(stayDialog).toContainText(`Room charge - ${checkInDate}`);
      await expect(stayDialog).toContainText('3,000.00 ETB');

      // Add Laundry charge of 250 ETB
      await stayDialog.locator('form select').first().selectOption('LAUNDRY');
      await stayDialog
        .locator('input[placeholder*="Charge description"]')
        .fill('Laundry shirt press');
      await stayDialog.locator('input[placeholder="Unit price (ETB)"]').fill('250');
      await stayDialog.locator('button:has-text("Add Charge")').click();

      await expect(stayDialog).toContainText('Laundry shirt press', { timeout: 10000 });
      await expect(stayDialog).toContainText('250.00 ETB');

      // Attempt Check Out -> expects BALANCE_DUE including 2 remaining room nights + laundry = 9,250.00 ETB
      await stayDialog.locator('button[role="tab"]:has-text("Check Out")').click();
      await stayDialog.locator('button:has-text("Complete Check-Out")').click();

      await expect(stayDialog).toContainText('Balance Due: 9,250.00 ETB', { timeout: 10000 });
      await expect(stayDialog).toContainText(`FOL-${reservation.confirmationNumber}`);
      // Receptionist must NOT see manager override checkbox
      await expect(stayDialog.locator('text=Hotel Manager Balance Override')).toHaveCount(0);

      // Record payment for exact balance (9,250.00 ETB) and check out
      await stayDialog.locator('button:has-text("Go to Folio & Take Payment")').click();
      const payInput = stayDialog.locator('input[placeholder="Amount (ETB)"]');
      await payInput.fill('9250');
      await stayDialog.locator('button:has-text("Record Payment")').click();

      await expect(pageB.getByText('Payment Recorded', { exact: true })).toBeVisible({
        timeout: 10000,
      });
      await expect(stayDialog).toContainText('Balance: 0.00 ETB', { timeout: 10000 });

      await stayDialog.locator('button[role="tab"]:has-text("Check Out")').click();
      await stayDialog.locator('button:has-text("Complete Check-Out")').click();
      await expect(pageB.getByText('Check-Out Complete', { exact: true })).toBeVisible({
        timeout: 10000,
      });

      // Assert Page A automatically updates Room 501 to Dirty WITHOUT reload
      await expect(room501CardOnA).toContainText('Dirty', { timeout: 10000 });
      expect(pageAReloaded).toBe(false);
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });

  test('4: MAINTENANCE room blocks check-in with toast; early check-in blocked for Receptionist, Hotel Manager sees override and requires reason', async ({
    browser,
  }) => {
    const maintRoom = await prisma.room.create({
      data: {
        hotelId,
        roomTypeId: suiteTypeId,
        floorId,
        roomNumber: '502',
        status: 'AVAILABLE',
      },
    });
    const earlyRoom = await prisma.room.create({
      data: {
        hotelId,
        roomTypeId: suiteTypeId,
        floorId,
        roomNumber: '503',
        status: 'AVAILABLE',
      },
    });

    const guest1 = await prisma.guest.create({
      data: {
        firstName: 'Dawit',
        lastName: 'Mekonnen',
        phone: '+251911550502',
        idType: 'PASSPORT',
        idNumber: 'EP502001',
        nationality: 'Ethiopian',
      },
    });

    const guest2 = await prisma.guest.create({
      data: {
        firstName: 'Hanna',
        lastName: 'Tesfaye',
        phone: '+251911550503',
        idType: 'NATIONAL_ID',
        idNumber: 'NID503001',
        nationality: 'Ethiopian',
      },
    });

    await prisma.reservation.create({
      data: {
        hotelId,
        roomTypeId: suiteTypeId,
        roomId: maintRoom.id,
        confirmationNumber: 'RES-E2E-MAINT',
        checkInDate: new Date(`${todayStr}T00:00:00.000Z`),
        checkOutDate: new Date(`${addDays(todayStr, 2)}T00:00:00.000Z`),
        adults: 1,
        children: 0,
        totalAmount: 6000,
        status: 'CONFIRMED',
        source: 'WALK_IN',
        createdBy: receptionistUserId,
        reservationGuests: {
          create: { guestId: guest1.id, isPrimary: true },
        },
      },
    });

    const futureArrival = addDays(todayStr, 2);
    await prisma.reservation.create({
      data: {
        hotelId,
        roomTypeId: suiteTypeId,
        roomId: earlyRoom.id,
        confirmationNumber: 'RES-E2E-EARLY',
        checkInDate: new Date(`${futureArrival}T00:00:00.000Z`),
        checkOutDate: new Date(`${addDays(futureArrival, 2)}T00:00:00.000Z`),
        adults: 1,
        children: 0,
        totalAmount: 6000,
        status: 'CONFIRMED',
        source: 'PHONE',
        createdBy: receptionistUserId,
        reservationGuests: {
          create: { guestId: guest2.id, isPrimary: true },
        },
      },
    });

    const recCtx = await browser.newContext();
    const mgrCtx = await browser.newContext();
    const recPage = await recCtx.newPage();
    const mgrPage = await mgrCtx.newPage();

    try {
      // Part A: Receptionist tries to check into Room 302 right as it enters MAINTENANCE -> blocked with toast
      await loginAs(recPage, 'receptionist@grandhotel.com');
      const maintRow = recPage.locator('tr', { hasText: 'RES-E2E-MAINT' });
      await expect(maintRow).toBeVisible({ timeout: 10000 });
      await maintRow.locator('button:has-text("Check In")').click();

      const recDialog = recPage.getByRole('dialog');
      await expect(recDialog).toContainText('RES-E2E-MAINT');
      await expect(recDialog.locator('#checkin-room-select')).toHaveValue(maintRoom.id);

      // Room moves to MAINTENANCE before Receptionist clicks Complete Check-In
      await prisma.room.update({
        where: { id: maintRoom.id },
        data: { status: 'MAINTENANCE' },
      });

      await recDialog.locator('button:has-text("Complete Check-In")').click();
      await expect(recPage.locator('text=ROOM_UNAVAILABLE').first()).toBeVisible({ timeout: 10000 });
      await expect(recPage.locator('text=MAINTENANCE').first()).toBeVisible({ timeout: 10000 });
      await recDialog.locator('button:has-text("Cancel")').click();

      // Part B: Early check-in before arrival date blocked for Receptionist & no override section visible
      await recPage.locator('input[type="date"]').first().fill(futureArrival);
      const earlyRowRec = recPage.locator('tr', { hasText: 'RES-E2E-EARLY' });
      await expect(earlyRowRec).toBeVisible({ timeout: 10000 });
      await earlyRowRec.locator('button:has-text("Check In")').click();

      await expect(recDialog).toContainText('Early Check-In Notice');
      await expect(recDialog.locator('text=Approve early check-in')).toHaveCount(0);
      await expect(recDialog.locator('button:has-text("Complete Check-In")')).toBeDisabled();

      // Part C: Hotel Manager DOES see override section, must enter reason, and succeeds
      await loginAs(mgrPage, 'manager@grandhotel.com');
      await mgrPage.locator('input[type="date"]').first().fill(futureArrival);
      const earlyRowMgr = mgrPage.locator('tr', { hasText: 'RES-E2E-EARLY' });
      await expect(earlyRowMgr).toBeVisible({ timeout: 10000 });
      await earlyRowMgr.locator('button:has-text("Check In")').click();

      const mgrDialog = mgrPage.getByRole('dialog');
      await expect(mgrDialog).toContainText('Early Check-In Notice');
      const overrideCheckbox = mgrDialog.locator('input[type="checkbox"]');
      await expect(overrideCheckbox).toBeVisible();
      await expect(mgrDialog.locator('button:has-text("Complete Check-In")')).toBeDisabled();

      // Checking box without reason still keeps Complete Check-In disabled
      await overrideCheckbox.check();
      await expect(mgrDialog.locator('button:has-text("Complete Check-In")')).toBeDisabled();

      // Enter written reason -> enables & completes early check-in
      await mgrDialog
        .locator('input[placeholder*="reason for early check-in"]')
        .fill('VIP flight arrived early, room is inspected and ready');
      await expect(mgrDialog.locator('button:has-text("Complete Check-In")')).toBeEnabled();
      await mgrDialog.locator('button:has-text("Complete Check-In")').click();

      await expect(mgrPage.getByText('Check-In Complete', { exact: true })).toBeVisible({
        timeout: 10000,
      });
    } finally {
      await recCtx.close();
      await mgrCtx.close();
    }
  });

  test('5: Extending an in-house stay into a conflicting next booking shows ROOM_UNAVAILABLE with conflicting arrival date', async ({
    page,
  }) => {
    const room504 = await prisma.room.create({
      data: {
        hotelId,
        roomTypeId: suiteTypeId,
        floorId,
        roomNumber: '504',
        status: 'OCCUPIED',
      },
    });

    const guestA = await prisma.guest.create({
      data: {
        firstName: 'Yonas',
        lastName: 'Bekele',
        phone: '+251911550504',
        idType: 'PASSPORT',
        idNumber: 'EP504001',
        nationality: 'Ethiopian',
      },
    });

    const guestB = await prisma.guest.create({
      data: {
        firstName: 'Meron',
        lastName: 'Alemu',
        phone: '+251911550505',
        idType: 'PASSPORT',
        idNumber: 'EP504002',
        nationality: 'Ethiopian',
      },
    });

    const stayCheckOut = addDays(todayStr, 2);
    const conflictArrival = addDays(todayStr, 3);
    const conflictDeparture = addDays(todayStr, 5);

    await prisma.reservation.create({
      data: {
        hotelId,
        roomTypeId: suiteTypeId,
        roomId: room504.id,
        confirmationNumber: 'RES-E2E-EXT',
        checkInDate: new Date(`${todayStr}T00:00:00.000Z`),
        checkOutDate: new Date(`${stayCheckOut}T00:00:00.000Z`),
        actualCheckIn: new Date(),
        adults: 1,
        children: 0,
        totalAmount: 6000,
        status: 'CHECKED_IN',
        source: 'WALK_IN',
        createdBy: receptionistUserId,
        reservationGuests: {
          create: { guestId: guestA.id, isPrimary: true },
        },
        folios: {
          create: {
            folioNumber: 'FOL-E2E-EXT-504',
            status: 'OPEN',
          },
        },
      },
    });

    await prisma.reservation.create({
      data: {
        hotelId,
        roomTypeId: suiteTypeId,
        roomId: room504.id,
        confirmationNumber: 'RES-E2E-NEXT',
        checkInDate: new Date(`${conflictArrival}T00:00:00.000Z`),
        checkOutDate: new Date(`${conflictDeparture}T00:00:00.000Z`),
        adults: 1,
        children: 0,
        totalAmount: 6000,
        status: 'CONFIRMED',
        source: 'WEBSITE',
        createdBy: receptionistUserId,
        reservationGuests: {
          create: { guestId: guestB.id, isPrimary: true },
        },
      },
    });

    await loginAs(page, 'receptionist@grandhotel.com');
    await page.click('#front-desk-tab-in-house');

    const row504 = page.locator('tr', { hasText: 'RES-E2E-EXT' });
    await expect(row504).toBeVisible({ timeout: 10000 });
    await row504.locator('button:has-text("Manage Stay")').click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Room 504');

    await dialog.locator('button[role="tab"]:has-text("Extend Stay")').click();
    await dialog.locator('input[type="date"]').fill(addDays(todayStr, 4));
    await dialog.locator('button:has-text("Confirm Stay Extension")').click();

    // Expect ROOM_UNAVAILABLE error + conflicting arrival date displayed cleanly
    await expect(dialog.locator('[role="alert"]')).toContainText('ROOM_UNAVAILABLE', {
      timeout: 10000,
    });
    await expect(dialog.locator('[role="alert"]')).toContainText(conflictArrival);
  });
});
