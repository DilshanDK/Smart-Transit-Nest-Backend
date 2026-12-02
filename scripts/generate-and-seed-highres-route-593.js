const { PrismaClient } = require('@prisma/client');
const dotenv = require('dotenv');
const https = require('https');
const fs = require('fs');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '../.env') });

const prisma = new PrismaClient();

const STOPS = [
  { name: 'Kandy', distanceFromStart: 0.0, longitude: 80.6337, latitude: 7.2906 },
  { name: 'Katugastota', distanceFromStart: 4.0, longitude: 80.6225, latitude: 7.3248 },
  { name: 'Akurana', distanceFromStart: 10.9, longitude: 80.6186, latitude: 7.3686 },
  { name: 'Alawathugoda', distanceFromStart: 16.5, longitude: 80.6033, latitude: 7.4111 },
  { name: 'Alwala (Elwala)', distanceFromStart: 21.7, longitude: 80.6094, latitude: 7.4475 },
  { name: 'Matale', distanceFromStart: 25.7, longitude: 80.6234, latitude: 7.4675 },
];

function fetchHighResRoadPath() {
  return new Promise((resolve, reject) => {
    const coordsStr = STOPS.map((s) => `${s.longitude},${s.latitude}`).join(';');
    const url = `https://router.project-osrm.org/route/v1/driving/${coordsStr}?overview=full&geometries=geojson`;

    console.log('🌐 Querying exact driving road network from OSRM...');
    https.get(url, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json.code === 'Ok' && json.routes && json.routes[0]) {
            const rawCoords = json.routes[0].geometry.coordinates;
            console.log(`✅ Retrieved ${rawCoords.length} road geometry vertices!`);
            resolve(rawCoords);
          } else {
            reject(new Error(`Failed to get route: ${json.code}`));
          }
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

async function run() {
  try {
    let highResCoords = [];
    const localJsonPath = path.join(__dirname, 'route-593-highres.json');

    try {
      highResCoords = await fetchHighResRoadPath();
      fs.writeFileSync(localJsonPath, JSON.stringify(highResCoords));
    } catch (err) {
      console.warn(`⚠️ OSRM fetch skipped (${err.message}); falling back to local route-593-highres.json`);
      if (fs.existsSync(localJsonPath)) {
        highResCoords = JSON.parse(fs.readFileSync(localJsonPath, 'utf8'));
      }
    }

    await prisma.$transaction(async (tx) => {
      const existing = await tx.route.findUnique({ where: { routeId: '593' } });
      if (existing) {
        await tx.routeStop.deleteMany({ where: { routeRefId: existing.id } });
        await tx.route.update({
          where: { id: existing.id },
          data: {
            routeName: 'Kandy - Matale',
            startTerminal: 'Kandy',
            endTerminal: 'Matale',
            baseFare: 50.0,
            ratePerKm: 12.0,
            pathCoordinates: highResCoords,
            stops: {
              create: STOPS.map((s, idx) => ({
                name: s.name,
                distanceFromStart: s.distanceFromStart,
                longitude: s.longitude,
                latitude: s.latitude,
                sortOrder: idx,
              })),
            },
          },
        });
      } else {
        await tx.route.create({
          data: {
            routeId: '593',
            routeName: 'Kandy - Matale',
            startTerminal: 'Kandy',
            endTerminal: 'Matale',
            baseFare: 50.0,
            ratePerKm: 12.0,
            pathCoordinates: highResCoords,
            stops: {
              create: STOPS.map((s, idx) => ({
                name: s.name,
                distanceFromStart: s.distanceFromStart,
                longitude: s.longitude,
                latitude: s.latitude,
                sortOrder: idx,
              })),
            },
          },
        });
      }
    });

    console.log('✅ Route 593 (Kandy - Matale) seeded in PostgreSQL!');
  } catch (error) {
    console.error('❌ Error seeding route:', error);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

run();
