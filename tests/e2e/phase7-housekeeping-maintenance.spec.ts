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

  test('Housekeeper 375px mobile view: sees only own/unassigned tasks, >=44px targets, Claim/Start/Complete, Report Fault, and zero guest/money/ID data', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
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
});
