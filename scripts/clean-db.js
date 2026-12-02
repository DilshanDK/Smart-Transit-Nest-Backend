const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function main() {
  try {
    console.log('🔌 Connecting to PostgreSQL...');
    await prisma.$connect();

    console.log('🧹 Deleting test passengers from passengers table...');
    const res = await prisma.passenger.deleteMany({});
    console.log(`✅ Deleted ${res.count} passenger(s).`);
  } catch (err) {
    console.error('❌ Error during database cleanup:', err);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
    console.log('👋 Connection closed.');
  }
}

main();
