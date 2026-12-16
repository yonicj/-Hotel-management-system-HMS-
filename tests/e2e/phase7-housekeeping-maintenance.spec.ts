import { test, expect, Page } from '@playwright/test';

const e2eDatabaseUrl =
  process.env.DATABASE_URL_E2E ||
  'postgresql://hms_admin:hms_secure_pass@localhost:5432/hms_e2e?schema=public';
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = e2eDatabaseUrl;
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { prisma } = require('../../apps/api/dist/config/database');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const bcrypt = require('bcryptjs');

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

async function loginAndNavigate(page: Page, email: string, targetHref: string) {
  await page.goto('/login');
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', 'Admin@1234');
  await page.click('button[type="submit"]');
  await page.waitForURL('**/dashboard', { timeout: 15000 });
  await page.goto(targetHref);
  await page.waitForLoadState('networkidle');
}

test.describe('Phase 7.3 End-to-End Verification: Housekeeping Mobile & Manager Views + Maintenance Page', () => {
  test.describe.configure({ timeout: 60000 });

  let hotelId: string;
  let unassignedTaskId: string;
  let assignedToOtherTaskId: string;
  let resolvedSeedReportId: string;
  let affectedReservationId: string;
  let faultRoomNumber = '731';
  let secretGuestName = 'Selamawit E2EHiddenGuest';
  let secretIdNumber = 'PP-E2E-991122';

  test.beforeAll(async () => {
    const todayStr = getHotelTodayStr();
    const hotel = await prisma.hotel.findFirstOrThrow();
    hotelId = hotel.id;

    const hkRole = await prisma.role.findUniqueOrThrow({ where: { name: 'Housekeeper' } });
    const manager = await prisma.user.findUniqueOrThrow({
      where: { email: 'manager@grandhotel.com' },
    });

    // Provision a second housekeeper so cross-housekeeper hiding & filter-by-housekeeper are tested
    const pwHash = await bcrypt.hash('Admin@1234', 10);
    const otherHk = await prisma.user.upsert({
      where: { email: 'housekeeper2@grandhotel.com' },
      update: { roleId: hkRole.id, isActive: true, passwordHash: pwHash },
      create: {
        hotelId,
        firstName: 'Mekdes',
        lastName: 'Bekele',
        email: 'housekeeper2@grandhotel.com',
        passwordHash: pwHash,
        roleId: hkRole.id,
      },
    });

    const floor7 = await prisma.floor.upsert({
      where: { hotelId_floorNumber: { hotelId, floorNumber: 7 } },
      update: {},
      create: { hotelId, floorNumber: 7, name: 'Seventh Floor' },
    });

    const rt = await prisma.roomType.findFirstOrThrow({ where: { hotelId } });

    const r1 = await prisma.room.upsert({
      where: { hotelId_roomNumber: { hotelId, roomNumber: '731' } },
      update: { status: 'DIRTY', floorId: floor7.id },
      create: {
        hotelId,
        roomTypeId: rt.id,
        floorId: floor7.id,
        roomNumber: '731',
        status: 'DIRTY',
      },
    });
    const r2 = await prisma.room.upsert({
      where: { hotelId_roomNumber: { hotelId, roomNumber: '732' } },
      update: { status: 'DIRTY', floorId: floor7.id },
      create: {
        hotelId,
        roomTypeId: rt.id,
        floorId: floor7.id,
        roomNumber: '732',
        status: 'DIRTY',
      },
    });
    const r3 = await prisma.room.upsert({
      where: { hotelId_roomNumber: { hotelId, roomNumber: '733' } },
      update: { status: 'AVAILABLE', floorId: floor7.id },
      create: {
        hotelId,
        roomTypeId: rt.id,
        floorId: floor7.id,
        roomNumber: '733',
        status: 'AVAILABLE',
      },
    });

    const todayUtc = new Date(`${todayStr}T00:00:00.000Z`);

    const t1 = await prisma.housekeepingTask.create({
      data: {
        roomId: r1.id,
        assignedTo: null,
        taskType: 'CHECKOUT_CLEAN',
        priority: 'HIGH',
        status: 'PENDING',
        scheduledDate: todayUtc,
      },
    });
    unassignedTaskId = t1.id;

    const t2 = await prisma.housekeepingTask.create({
      data: {
        roomId: r2.id,
        assignedTo: otherHk.id,
        taskType: 'STAYOVER_CLEAN',
        priority: 'NORMAL',
        status: 'PENDING',
        scheduledDate: todayUtc,
      },
    });
    assignedToOtherTaskId = t2.id;

    // Seed a guest + upcoming affected reservation on Room 731 (within 14 days)
    const guest = await prisma.guest.create({
      data: {
        firstName: 'Selamawit',
        lastName: 'E2EHiddenGuest',
        phone: '+251911731731',
        idType: 'PASSPORT',
        idNumber: secretIdNumber,
        nationality: 'Ethiopian',
      },
    });

    const affectedRes = await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-E2E-731',
        hotelId,
        roomTypeId: rt.id,
        roomId: r1.id,
        checkInDate: new Date(`${addDays(todayStr, 2)}T00:00:00.000Z`),
        checkOutDate: new Date(`${addDays(todayStr, 4)}T00:00:00.000Z`),
        adults: 1,
        status: 'CONFIRMED',
        totalAmount: 4850,
        createdBy: manager.id,
        reservationGuests: {
          create: { guestId: guest.id, isPrimary: true },
        },
      },
    });
    affectedReservationId = affectedRes.id;

    // Seed one historical RESOLVED report so Maintenance page shows both open & resolved filters
    const resolvedReport = await prisma.maintenanceReport.create({
      data: {
        roomId: r3.id,
        reportedBy: manager.id,
        resolvedBy: manager.id,
        issueType: 'ELECTRICAL',
        description: 'Desk outlet cover replaced',
        priority: 'LOW',
        status: 'RESOLVED',
        previousRoomStatus: 'DIRTY',
        blocksRoom: true,
        resolutionNotes: 'Replaced faceplate and verified ground',
        resolvedAt: new Date(),
      },
    });
    resolvedSeedReportId = resolvedReport.id;
  });

  test('Housekeeper 375x667 mobile view: sees only own/unassigned tasks, >=44px targets, Claim/Start/Complete, Report Fault, and zero guest/money/ID data', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 375, height: 667 },
    });
    const page = await context.newPage();

    await loginAndNavigate(page, 'housekeeper@grandhotel.com', '/housekeeping');

    // Assert zero horizontal overflow at 375px wide
    const overflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth > window.innerWidth;
    });
    expect(overflow).toBe(false);

    // Unassigned Room 731 card appears with floor, priority, task type; Room 732 (other HK) must NOT appear
    const unassignedCard = page.getByTestId(`hk-task-card-${unassignedTaskId}`);
    await expect(unassignedCard).toBeVisible();
    await expect(unassignedCard).toContainText(`Room ${faultRoomNumber}`);
    await expect(unassignedCard).toContainText('Floor 7');
    await expect(unassignedCard).toContainText('HIGH');
    await expect(unassignedCard).toContainText('Checkout Clean');
    await expect(page.getByTestId(`hk-task-card-${assignedToOtherTaskId}`)).toHaveCount(0);

    // Housekeeper never sees guest names, money (ETB / 4,850), or ID numbers
    const bodyTextHk = await page.locator('body').innerText();
    expect(bodyTextHk).not.toContain(secretGuestName);
    expect(bodyTextHk).not.toContain(secretIdNumber);
    expect(bodyTextHk).not.toContain('ETB');

    // Touch targets on cards are >= 44px tall
    const claimBtn = unassignedCard.getByRole('button', { name: 'Claim' });
    const claimBox = await claimBtn.boundingBox();
    expect(claimBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    // One-tap Claim -> Start cleaning -> Mark clean
    await claimBtn.click();
    const startBtn = unassignedCard.getByRole('button', { name: 'Start cleaning' });
    await expect(startBtn).toBeVisible();
    expect((await startBtn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

    await startBtn.click();
    const markCleanBtn = unassignedCard.getByRole('button', { name: 'Mark clean' });
    await expect(markCleanBtn).toBeVisible();
    expect((await markCleanBtn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

    await markCleanBtn.click();
    await expect(unassignedCard).toContainText('Completed');

    // One-tap Report fault form from Room 731 card
    const faultBtn = unassignedCard.getByRole('button', { name: 'Report fault' });
    expect((await faultBtn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    await faultBtn.click();

    await page.getByRole('button', { name: 'HIGH' }).click();
    await page.fill(
      'textarea[placeholder*="Describe the issue"]',
      'Bathroom exhaust fan buzzing loudly'
    );
    await page.getByRole('button', { name: 'Submit Fault' }).click();
    await expect(page.getByText('Report Room Fault')).toBeHidden({ timeout: 10000 });

    // Visit /maintenance as Housekeeper too -> verify Resolve button & guest/money/ID data are hidden
    await page.goto('/maintenance');
    await page.waitForLoadState('networkidle');
    await expect(page.getByText('Bathroom exhaust fan buzzing loudly')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Resolve' })).toHaveCount(0);

    const maintBodyHk = await page.locator('body').innerText();
    expect(maintBodyHk).not.toContain(secretGuestName);
    expect(maintBodyHk).not.toContain(secretIdNumber);
    expect(maintBodyHk).not.toContain('ETB');

    await context.close();
  });

  test('Manager views: /housekeeping board by floor & status, filter, assign & auto-assign; /maintenance filters, affected reservations move link & Resolve modal', async ({
    page,
  }) => {
    await loginAndNavigate(page, 'manager@grandhotel.com', '/housekeeping');

    // Manager board sees Room 732 (assigned to Mekdes Bekele)
    await expect(page.getByText('Floor 7 • Seventh Floor')).toBeVisible();
    const mgrCard732 = page.getByTestId(`manager-task-card-${assignedToOtherTaskId}`);
    await expect(mgrCard732).toBeVisible();

    // Filter by housekeeper "Almaz Kebede" hides Room 732, then switching back to All shows it
    const hkFilterSelect = page.getByLabel('Filter by Housekeeper');
    const almazOption = await hkFilterSelect
      .locator('option', { hasText: 'Almaz Kebede' })
      .getAttribute('value');
    expect(almazOption).toBeTruthy();
    await hkFilterSelect.selectOption(almazOption!);
    await expect(mgrCard732).toHaveCount(0);
    await hkFilterSelect.selectOption('ALL');
    await expect(mgrCard732).toBeVisible();

    // Auto-assign button works (even if all are assigned or assigns newly created unassigned task)
    await page.getByRole('button', { name: 'New Task' }).click();
    await page.locator('form select').first().selectOption(
      (await prisma.room.findUniqueOrThrow({
        where: { hotelId_roomNumber: { hotelId, roomNumber: '733' } },
      })).id
    );
    await page.getByRole('button', { name: 'Create Task' }).click();
    await expect(page.getByText('Create Housekeeping Task')).toBeHidden({ timeout: 10000 });

    await page.getByRole('button', { name: 'Auto-assign' }).click();
    await expect(page.getByText(/Assigned \d+ task/)).toBeVisible({ timeout: 10000 });

    // Navigate to /maintenance as Manager
    await page.goto('/maintenance');
    await page.waitForLoadState('networkidle');

    // Open & Resolved reports appear; test priority and status filters
    await expect(page.getByText('Bathroom exhaust fan buzzing loudly')).toBeVisible();
    await expect(page.getByTestId(`maintenance-report-${resolvedSeedReportId}`)).toBeVisible();

    await page.getByLabel('Filter by Priority').selectOption('LOW');
    await expect(page.getByTestId(`maintenance-report-${resolvedSeedReportId}`)).toBeVisible();
    await expect(page.getByText('Bathroom exhaust fan buzzing loudly')).toHaveCount(0);
    await page.getByLabel('Filter by Priority').selectOption('ALL');

    await page.getByLabel('Filter by Status').selectOption('OPEN');
    await expect(page.getByText('Bathroom exhaust fan buzzing loudly')).toBeVisible();
    await expect(page.getByTestId(`maintenance-report-${resolvedSeedReportId}`)).toHaveCount(0);

    // Affected reservation appears under Room 731 fault with a Move Reservation link
    await expect(page.getByText('RES-E2E-731')).toBeVisible();
    await expect(page.getByText(secretGuestName)).toBeVisible();
    const moveLink = page.locator(`a[href="/reservations?reservationId=${affectedReservationId}"]`);
    await expect(moveLink).toBeVisible();

    // Open Resolve modal, verify DIRTY & AVAILABLE choices and required notes, resolve -> AVAILABLE
    await page.getByRole('button', { name: 'Resolve' }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: /DIRTY/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /AVAILABLE/ })).toBeVisible();

    await dialog.getByRole('button', { name: /AVAILABLE/ }).click();
    await dialog
      .locator('textarea')
      .fill('Replaced exhaust fan motor and tested airflow for 10 minutes');
    await dialog.getByRole('button', { name: 'Confirm Resolution' }).click();

    await expect(dialog).toBeHidden({ timeout: 10000 });
    await page.getByLabel('Filter by Status').selectOption('RESOLVED');
    await expect(page.getByText('Bathroom exhaust fan buzzing loudly')).toBeVisible();
  });

  test('Check-out creates a task; Housekeeper (375x667) claims, starts, and completes it; Receptionist open Room Rack syncs DIRTY -> CLEANING -> AVAILABLE without reload', async ({
    browser,
  }) => {
    const todayStr = getHotelTodayStr();
    const yesterdayStr = addDays(todayStr, -1);

    const floor7 = await prisma.floor.findUniqueOrThrow({
      where: { hotelId_floorNumber: { hotelId, floorNumber: 7 } },
    });
    const rt = await prisma.roomType.findFirstOrThrow({ where: { hotelId } });
    const receptionist = await prisma.user.findUniqueOrThrow({
      where: { email: 'receptionist@grandhotel.com' },
    });

    const room740 = await prisma.room.upsert({
      where: { hotelId_roomNumber: { hotelId, roomNumber: '740' } },
      update: { status: 'OCCUPIED', floorId: floor7.id },
      create: {
        hotelId,
        roomTypeId: rt.id,
        floorId: floor7.id,
        roomNumber: '740',
        status: 'OCCUPIED',
      },
    });

    const guest740 = await prisma.guest.create({
      data: {
        firstName: 'Dawit',
        lastName: 'E2ECheckout',
        phone: '+251911740740',
        idType: 'PASSPORT',
        idNumber: 'ET-740-PASS',
        nationality: 'Ethiopian',
      },
    });

    const res740 = await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-E2E-740',
        hotelId,
        roomTypeId: rt.id,
        roomId: room740.id,
        checkInDate: new Date(`${yesterdayStr}T00:00:00.000Z`),
        checkOutDate: new Date(`${todayStr}T00:00:00.000Z`),
        actualCheckIn: new Date(),
        adults: 1,
        status: 'CHECKED_IN',
        totalAmount: 100,
        createdBy: receptionist.id,
        reservationGuests: {
          create: { guestId: guest740.id, isPrimary: true },
        },
      },
    });

    const folio740 = await prisma.folio.create({
      data: {
        reservationId: res740.id,
        folioNumber: `FOL-${res740.confirmationNumber}`,
        status: 'OPEN',
      },
    });

    await prisma.folioCharge.create({
      data: {
        folioId: folio740.id,
        chargeType: 'ROOM_RATE',
        description: `Room charge - ${yesterdayStr}`,
        quantity: 1,
        unitPrice: 100,
        amount: 100,
        businessDate: new Date(`${yesterdayStr}T00:00:00.000Z`),
        postingKey: `room:${res740.id}:${yesterdayStr}`,
        postedBy: receptionist.id,
      },
    });

    await prisma.payment.create({
      data: {
        reservationId: res740.id,
        folioId: folio740.id,
        amount: 100,
        method: 'TELEBIRR',
        referenceNumber: 'TLB-740',
        status: 'COMPLETED',
        processedBy: receptionist.id,
      },
    });

    const rackCtx = await browser.newContext();
    const checkoutCtx = await browser.newContext();
    const hkCtx = await browser.newContext({ viewport: { width: 375, height: 667 } });

    const rackPage = await rackCtx.newPage();
    const checkoutPage = await checkoutCtx.newPage();
    const hkPage = await hkCtx.newPage();

    try {
      // 1. Receptionist A opens Front Desk Room Rack and must NEVER reload
      await loginAndNavigate(rackPage, 'receptionist@grandhotel.com', '/front-desk');
      await rackPage.click('#front-desk-tab-room-rack');
      await expect(rackPage.locator('text=Live Room Sync')).toBeVisible({ timeout: 10000 });

      const room740RackCard = rackPage.locator('button', { hasText: 'Room 740' }).first();
      await expect(room740RackCard).toBeVisible({ timeout: 10000 });
      await expect(room740RackCard).toContainText('Occupied');

      let rackReloaded = false;
      rackPage.on('load', () => {
        rackReloaded = true;
      });

      // 2. Receptionist B checks out Room 740 -> creates unassigned CHECKOUT_CLEAN task & sets room DIRTY
      await loginAndNavigate(checkoutPage, 'receptionist@grandhotel.com', '/front-desk');
      await checkoutPage.click('#front-desk-tab-in-house');
      const inHouseRow = checkoutPage.locator('tr', { hasText: 'RES-E2E-740' });
      await expect(inHouseRow).toBeVisible({ timeout: 10000 });
      await inHouseRow.locator('button:has-text("Manage Stay")').click();

      const stayDialog = checkoutPage.getByRole('dialog');
      await expect(stayDialog).toContainText('Room 740');
      await stayDialog.locator('button[role="tab"]:has-text("Check Out")').click();
      await stayDialog.locator('button:has-text("Complete Check-Out")').click();
      await expect(checkoutPage.getByText('Check-Out Complete', { exact: true })).toBeVisible({
        timeout: 10000,
      });

      // Room Rack updates live to DIRTY without reload
      await expect(room740RackCard).toContainText('Dirty', { timeout: 10000 });

      // 3. Housekeeper (375x667) sees the auto-created task, claims, starts cleaning, and completes
      await loginAndNavigate(hkPage, 'housekeeper@grandhotel.com', '/housekeeping');
      const createdTask = await prisma.housekeepingTask.findFirstOrThrow({
        where: { roomId: room740.id, taskType: 'CHECKOUT_CLEAN' },
        orderBy: { createdAt: 'desc' },
      });

      const taskCard740 = hkPage.getByTestId(`hk-task-card-${createdTask.id}`);
      await expect(taskCard740).toBeVisible({ timeout: 10000 });
      await expect(taskCard740).toContainText('Room 740');

      await taskCard740.getByRole('button', { name: 'Claim' }).click();
      await expect(taskCard740.getByRole('button', { name: 'Start cleaning' })).toBeVisible({
        timeout: 10000,
      });
      await taskCard740.getByRole('button', { name: 'Start cleaning' }).click();

      // Room Rack updates live to CLEANING without reload
      await expect(room740RackCard).toContainText('Cleaning', { timeout: 10000 });

      await expect(taskCard740.getByRole('button', { name: 'Mark clean' })).toBeVisible({
        timeout: 10000,
      });
      await taskCard740.getByRole('button', { name: 'Mark clean' }).click();

      // Room Rack updates live to AVAILABLE without reload
      await expect(room740RackCard).toContainText('Available', { timeout: 10000 });
      expect(rackReloaded).toBe(false);
    } finally {
      await rackCtx.close();
      await checkoutCtx.close();
      await hkCtx.close();
    }
  });

  test('Fault on a vacant room blocks check-in until Hotel Manager resolves it; fault on an occupied room keeps OCCUPIED', async ({
    browser,
  }) => {
    const todayStr = getHotelTodayStr();
    const floor7 = await prisma.floor.findUniqueOrThrow({
      where: { hotelId_floorNumber: { hotelId, floorNumber: 7 } },
    });
    const rt = await prisma.roomType.findFirstOrThrow({ where: { hotelId } });
    const receptionist = await prisma.user.findUniqueOrThrow({
      where: { email: 'receptionist@grandhotel.com' },
    });

    const vacantRoom = await prisma.room.upsert({
      where: { hotelId_roomNumber: { hotelId, roomNumber: '741' } },
      update: { status: 'AVAILABLE', floorId: floor7.id },
      create: {
        hotelId,
        roomTypeId: rt.id,
        floorId: floor7.id,
        roomNumber: '741',
        status: 'AVAILABLE',
      },
    });
    const occRoom = await prisma.room.upsert({
      where: { hotelId_roomNumber: { hotelId, roomNumber: '742' } },
      update: { status: 'OCCUPIED', floorId: floor7.id },
      create: {
        hotelId,
        roomTypeId: rt.id,
        floorId: floor7.id,
        roomNumber: '742',
        status: 'OCCUPIED',
      },
    });

    const arrivalGuest = await prisma.guest.create({
      data: {
        firstName: 'Hanna',
        lastName: 'E2EFaultArrival',
        phone: '+251911741741',
        idType: 'NATIONAL_ID',
        idNumber: 'NID-741',
        nationality: 'Ethiopian',
      },
    });
    const occGuest = await prisma.guest.create({
      data: {
        firstName: 'Beka',
        lastName: 'E2EFaultOccupied',
        phone: '+251911742742',
        idType: 'PASSPORT',
        idNumber: 'PP-742',
        nationality: 'Ethiopian',
      },
    });

    await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-E2E-741',
        hotelId,
        roomTypeId: rt.id,
        roomId: vacantRoom.id,
        checkInDate: new Date(`${todayStr}T00:00:00.000Z`),
        checkOutDate: new Date(`${addDays(todayStr, 2)}T00:00:00.000Z`),
        adults: 1,
        status: 'CONFIRMED',
        totalAmount: 240,
        createdBy: receptionist.id,
        reservationGuests: {
          create: { guestId: arrivalGuest.id, isPrimary: true },
        },
      },
    });

    await prisma.reservation.create({
      data: {
        confirmationNumber: 'RES-E2E-742',
        hotelId,
        roomTypeId: rt.id,
        roomId: occRoom.id,
        checkInDate: new Date(`${todayStr}T00:00:00.000Z`),
        checkOutDate: new Date(`${addDays(todayStr, 2)}T00:00:00.000Z`),
        actualCheckIn: new Date(),
        adults: 1,
        status: 'CHECKED_IN',
        totalAmount: 240,
        createdBy: receptionist.id,
        reservationGuests: {
          create: { guestId: occGuest.id, isPrimary: true },
        },
      },
    });

    const hkCtx = await browser.newContext({ viewport: { width: 375, height: 667 } });
    const recCtx = await browser.newContext();
    const mgrCtx = await browser.newContext();

    const hkPage = await hkCtx.newPage();
    const recPage = await recCtx.newPage();
    const mgrPage = await mgrCtx.newPage();

    try {
      // 1. Housekeeper (375x667) reports a fault on vacant Room 741 AND occupied Room 742
      await loginAndNavigate(hkPage, 'housekeeper@grandhotel.com', '/housekeeping');

      await hkPage.getByRole('button', { name: 'Report fault' }).first().click();
      await hkPage.locator('select[aria-label="Room"]').selectOption(vacantRoom.id);
      await hkPage.getByRole('button', { name: 'HIGH' }).click();
      await hkPage
        .locator('textarea[placeholder*="Describe the issue"]')
        .fill('Vacant room 741 door lock jammed');
      await hkPage.getByRole('button', { name: 'Submit Fault' }).click();
      await expect(hkPage.getByText('Report Room Fault')).toBeHidden({ timeout: 10000 });

      await hkPage.getByRole('button', { name: 'Report fault' }).first().click();
      await hkPage.locator('select[aria-label="Room"]').selectOption(occRoom.id);
      await hkPage
        .locator('textarea[placeholder*="Describe the issue"]')
        .fill('Occupied room 742 bathroom mirror light flickering');
      await hkPage.getByRole('button', { name: 'Submit Fault' }).click();
      await expect(hkPage.getByText('Report Room Fault')).toBeHidden({ timeout: 10000 });

      // Occupied room 742 MUST stay OCCUPIED
      const occRoomAfterFault = await prisma.room.findUniqueOrThrow({ where: { id: occRoom.id } });
      expect(occRoomAfterFault.status).toBe('OCCUPIED');

      const vacantRoomAfterFault = await prisma.room.findUniqueOrThrow({
        where: { id: vacantRoom.id },
      });
      expect(vacantRoomAfterFault.status).toBe('MAINTENANCE');

      // 2. Receptionist tries to check in RES-E2E-741 into Room 741 -> blocked because Room 741 is MAINTENANCE
      await loginAndNavigate(recPage, 'receptionist@grandhotel.com', '/front-desk');
      await recPage.click('#front-desk-tab-room-rack');
      await expect(recPage.locator('button', { hasText: 'Room 742' }).first()).toContainText(
        'Occupied'
      );
      await expect(recPage.locator('button', { hasText: 'Room 741' }).first()).toContainText(
        'Maintenance'
      );

      await recPage.click('#front-desk-tab-arrivals');
      const arrRow = recPage.locator('tr', { hasText: 'RES-E2E-741' });
      await expect(arrRow).toBeVisible({ timeout: 10000 });
      await arrRow.locator('button:has-text("Check In")').click();

      const checkInDialog = recPage.getByRole('dialog');
      await expect(checkInDialog).toBeVisible();
      await expect(checkInDialog).toContainText('Pre-assigned Room 741 is currently MAINTENANCE');
      await expect(checkInDialog.locator('button:has-text("Complete Check-In")')).toBeDisabled();
      await checkInDialog.locator('button:has-text("Cancel")').click();

      // 3. Hotel Manager resolves Room 741's fault and chooses AVAILABLE
      await loginAndNavigate(mgrPage, 'manager@grandhotel.com', '/maintenance');
      const vacantFaultCard = mgrPage
        .locator('article', { hasText: 'Vacant room 741 door lock jammed' })
        .first();
      await expect(vacantFaultCard).toBeVisible({ timeout: 10000 });
      await vacantFaultCard.getByRole('button', { name: 'Resolve' }).click();

      const resolveDialog = mgrPage.getByRole('dialog');
      await expect(resolveDialog).toBeVisible();
      await resolveDialog.getByRole('button', { name: /AVAILABLE/ }).click();
      await resolveDialog
        .locator('textarea')
        .fill('Replaced smart lock battery pack and verified keycard entry');
      await resolveDialog.getByRole('button', { name: 'Confirm Resolution' }).click();
      await expect(resolveDialog).toBeHidden({ timeout: 10000 });

      // 4. Receptionist retries check-in on RES-E2E-741 -> Room 741 is AVAILABLE and check-in succeeds cleanly
      await arrRow.locator('button:has-text("Check In")').click();
      await expect(checkInDialog).toBeVisible();
      await expect(checkInDialog.locator('#checkin-room-select')).toHaveValue(vacantRoom.id);
      await expect(checkInDialog.locator('button:has-text("Complete Check-In")')).toBeEnabled();
      await checkInDialog.locator('button:has-text("Complete Check-In")').click();
      await expect(recPage.getByText('Check-In Complete', { exact: true })).toBeVisible({
        timeout: 10000,
      });
    } finally {
      await hkCtx.close();
      await recCtx.close();
      await mgrCtx.close();
    }
  });
});
