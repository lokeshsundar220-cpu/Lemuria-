/**
 * Read-only pre-migration audit script: detects duplicate OFFERED TaskOffer documents
 * per taskId or per staffId BEFORE creating partial unique indexes on taskOffers.
 * Does NOT modify any database records.
 */
require('dotenv').config();
const { connectDB, disconnectDB } = require('../src/config/db');
const { TaskOffer } = require('../src/models');

async function auditDuplicateOffers() {
  try {
    await connectDB();

    const dupByTask = await TaskOffer.aggregate([
      { $match: { status: 'OFFERED' } },
      { $group: { _id: '$taskId', count: { $sum: 1 }, ids: { $push: '$_id' } } },
      { $match: { count: { $gt: 1 } } }
    ]);

    const dupByStaff = await TaskOffer.aggregate([
      { $match: { status: 'OFFERED' } },
      { $group: { _id: '$staffId', count: { $sum: 1 }, ids: { $push: '$_id' } } },
      { $match: { count: { $gt: 1 } } }
    ]);

    console.log('Duplicate OFFERED rows by taskId:', JSON.stringify(dupByTask, null, 2));
    console.log('Duplicate OFFERED rows by staffId:', JSON.stringify(dupByStaff, null, 2));

    if (dupByTask.length === 0 && dupByStaff.length === 0) {
      console.log('READY: Safe to build uniq_active_offer_per_task and uniq_active_offer_per_staff.');
    } else {
      console.warn('BLOCKED: Resolve duplicate OFFERED documents above before building unique partial indexes.');
      process.exitCode = 1;
    }
  } finally {
    await disconnectDB();
  }
}

if (require.main === module) {
  auditDuplicateOffers().catch((err) => {
    console.error('[Audit Failed]', err.message);
    process.exit(1);
  });
}

module.exports = { auditDuplicateOffers };
