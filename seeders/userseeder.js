const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcrypt');

const prisma = new PrismaClient();

const DEFAULT_SEED_WALLET_BALANCE = 1500.0;
const SEED_SANDBOX_INTENT_ID = 'sandbox_seed_pa_test99';

async function seed() {
  const resetWallets = process.argv.includes('--reset-wallets');
  console.log(
    `🌱 Starting PostgreSQL User Database Seeder (${resetWallets ? 'RESET WALLETS + LEDGER' : 'SAFE MODE'})...`,
  );

  try {
    const passengerId = '6a2ae9ae-e7a1-4669-8e05-4ae100000001';
    const companyId = '6a2ae9af-e7a1-4669-8e05-4ae200000002';
    const driverId = '6a2ae702-1b45-4c18-92eb-89d300000003';

    const testPassword = 'Password123';
    console.log(`🔐 Hashing password...`);
    const passwordHash = await bcrypt.hash(testPassword, 12);

    const passengerEmail = 'dilshanhp31@gmail.com';
    const companyEmail = 'dilshandk84@gmail.com';
    const driverEmail = 'dilshankumara255@gmail.com';
    const adminEmail = 'admin@dilshandk.dev';

    // 1. SEED PASSENGER (Safe mode preserves existing walletBalance & ledger logs)
    const { passenger, ledgerSynced } = await prisma.$transaction(
      async (tx) => {
        const existing = await tx.passenger.findUnique({
          where: { email: passengerEmail },
          select: { id: true },
        });

        const pax = await tx.passenger.upsert({
          where: { email: passengerEmail },
          update: {
            passengerId: 'PA-TEST99',
            fullName: 'John Passenger',
            passwordHash,
            nfcUid: 'NFC-PASS-9999',
            ...(resetWallets ? { walletBalance: DEFAULT_SEED_WALLET_BALANCE } : {}),
          },
          create: {
            id: passengerId,
            passengerId: 'PA-TEST99',
            email: passengerEmail,
            fullName: 'John Passenger',
            passwordHash,
            walletBalance: DEFAULT_SEED_WALLET_BALANCE,
            nfcUid: 'NFC-PASS-9999',
          },
        });

        if (resetWallets) {
          await tx.transaction.deleteMany({ where: { passengerId: pax.id } });
          await tx.journey.deleteMany({ where: { passengerId: pax.id } });
        }

        if (resetWallets || !existing) {
          await tx.transaction.upsert({
            where: { stripePaymentIntentId: SEED_SANDBOX_INTENT_ID },
            update: {
              passengerId: pax.id,
              type: 'WALLET_TOPUP',
              paymentProvider: 'SANDBOX',
              status: 'SUCCEEDED',
              amount: DEFAULT_SEED_WALLET_BALANCE.toFixed(2),
            },
            create: {
              passengerId: pax.id,
              type: 'WALLET_TOPUP',
              paymentProvider: 'SANDBOX',
              status: 'SUCCEEDED',
              amount: DEFAULT_SEED_WALLET_BALANCE.toFixed(2),
              stripePaymentIntentId: SEED_SANDBOX_INTENT_ID,
            },
          });
        }

        return { passenger: pax, ledgerSynced: resetWallets || !existing };
      },
      { maxWait: 10000, timeout: 20000 },
    );
    console.log(
      `✅ Passenger seeded: ${passenger.email}${ledgerSynced ? ' (wallet & sandbox ledger reset to LKR 1500.00)' : ' (existing wallet balance preserved)'}`,
    );

    // 1B. SYNC DUAL-ROLE PASSENGER ACCOUNT (allows driverEmail to also sign in as Passenger on Web/App with Password123)
    await prisma.passenger.upsert({
      where: { email: driverEmail },
      update: {
        passwordHash,
      },
      create: {
        passengerId: 'PA-PAEDZA',
        email: driverEmail,
        fullName: 'DILSHAN KUMARA',
        passwordHash,
        walletBalance: 0.0,
      },
    });
    console.log(`✅ Dual-role Passenger synced: ${driverEmail} (existing wallet & profile preserved)`);

    // 2. SEED BUS COMPANY (Safe mode preserves existing pendingLedgerBalance)
    const company = await prisma.busCompany.upsert({
      where: { email: companyEmail },
      update: {
        companyId: 'CO-TEST99',
        companyName: 'City Transit Operators',
        passwordHash,
        stripeConnectAccountId: 'acct_123fakeconnect',
        isOnboarded: true,
        ...(resetWallets ? { pendingLedgerBalance: 0.0 } : {}),
      },
      create: {
        id: companyId,
        companyId: 'CO-TEST99',
        companyName: 'City Transit Operators',
        email: companyEmail,
        passwordHash,
        stripeConnectAccountId: 'acct_123fakeconnect',
        pendingLedgerBalance: 0.0,
        isOnboarded: true,
      },
    });
    console.log(`✅ Company seeded: ${companyEmail}`);

    // 3. SEED DRIVER
    await prisma.driver.upsert({
      where: { email: driverEmail },
      update: {
        driverId: 'DR-TEST99',
        fullName: 'Dave Driver',
        passwordHash,
        licenseNumber: 'DL-987654321',
        companyId: company.id,
        assignedRouteId: '593',
        isOnShift: false,
      },
      create: {
        id: driverId,
        driverId: 'DR-TEST99',
        email: driverEmail,
        fullName: 'Dave Driver',
        passwordHash,
        licenseNumber: 'DL-987654321',
        companyId: company.id,
        assignedRouteId: '593',
        isOnShift: false,
      },
    });
    console.log(`✅ Driver seeded: ${driverEmail}`);

    // 4. SEED SUPER ADMIN
    await prisma.admin.upsert({
      where: { email: adminEmail },
      update: {
        adminId: 'AD-SUPER1',
        fullName: 'Super Admin',
        passwordHash,
      },
      create: {
        id: '6a2ae703-1b45-4c18-92eb-89d300000004',
        adminId: 'AD-SUPER1',
        email: adminEmail,
        fullName: 'Super Admin',
        passwordHash,
      },
    });
    console.log(`✅ Super Admin seeded: ${adminEmail}`);

    console.log('🎉 PostgreSQL seeding completed successfully!');
  } catch (error) {
    console.error('❌ Error seeding database:', error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

seed();
