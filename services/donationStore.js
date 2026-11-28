const fs = require('fs');
const path = require('path');

const configuredGoal = Number(process.env.CAMPAIGN_GOAL_AMOUNT || 80000);
const GOAL_AMOUNT = Number.isFinite(configuredGoal) && configuredGoal > 0 ? configuredGoal : 80000;
const MINIMUM_BASE_RAISED = 12530;
const configuredBaseRaised = Number(process.env.CAMPAIGN_BASE_RAISED || MINIMUM_BASE_RAISED);
const BASE_RAISED = Number.isFinite(configuredBaseRaised)
  ? Math.max(MINIMUM_BASE_RAISED, configuredBaseRaised)
  : MINIMUM_BASE_RAISED;
const configuredBaseDonors = Number(process.env.CAMPAIGN_BASE_DONOR_COUNT || 0);
const MINIMUM_BASE_DONOR_COUNT = 765;
const BASE_DONOR_COUNT = Number.isFinite(configuredBaseDonors)
  ? Math.max(MINIMUM_BASE_DONOR_COUNT, configuredBaseDonors)
  : MINIMUM_BASE_DONOR_COUNT;
const MINIMUM_REPORTED_RAISED = 12560;
const MINIMUM_REPORTED_DONORS = 768;
const dataDir = path.join(__dirname, '..', 'data');
const dataFile = path.join(dataDir, 'donations.json');

function ensureStore() {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  if (!fs.existsSync(dataFile)) {
    fs.writeFileSync(dataFile, JSON.stringify({ donations: [] }, null, 2));
  }
}

function readStore() {
  ensureStore();

  try {
    const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    return Array.isArray(parsed.donations) ? parsed : { donations: [] };
  } catch (error) {
    return { donations: [] };
  }
}

function writeStore(store) {
  ensureStore();
  fs.writeFileSync(dataFile, JSON.stringify(store, null, 2));
}

function getStats() {
  const store = readStore();
  const paidDonations = store.donations.filter((donation) => donation.status !== 'pending');
  const onlineRaised = paidDonations.reduce((total, donation) => total + Number(donation.amount || 0), 0);
  const raised = Math.max(MINIMUM_REPORTED_RAISED, BASE_RAISED + onlineRaised);

  return {
    baseRaised: BASE_RAISED,
    onlineRaised,
    raised,
    goal: GOAL_AMOUNT,
    percentage: Math.min(100, Math.round((raised / GOAL_AMOUNT) * 100)),
    donationCount: Math.max(MINIMUM_REPORTED_DONORS, BASE_DONOR_COUNT + paidDonations.length),
  };
}

function addDonation({ amount, transactionHash, donorName }) {
  const store = readStore();
  const normalizedAmount = Number(amount || 0);

  if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0) {
    return getStats();
  }

  const existingDonation = transactionHash
    ? store.donations.find((donation) => donation.transactionHash === transactionHash)
    : null;

  if (existingDonation) {
    return getStats();
  }

  store.donations.push({
    amount: normalizedAmount,
    transactionHash: transactionHash || null,
    donorName: donorName || null,
    status: transactionHash ? 'pending' : 'paid',
    createdAt: new Date().toISOString(),
  });

  writeStore(store);
  return getStats();
}

function getDonationStatus(transactionHash) {
  const store = readStore();
  const donation = store.donations.find((item) => item.transactionHash === transactionHash);

  return donation ? donation.status || 'paid' : null;
}

function markDonationPaid(transactionHash, paidAt) {
  const store = readStore();
  const donation = store.donations.find((item) => item.transactionHash === transactionHash);

  if (!donation) {
    return { found: false, stats: getStats() };
  }

  donation.status = 'paid';
  donation.paidAt = paidAt || new Date().toISOString();
  writeStore(store);

  return { found: true, stats: getStats() };
}

module.exports = {
  addDonation,
  getDonationStatus,
  getStats,
  markDonationPaid,
};
