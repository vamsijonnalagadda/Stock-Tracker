import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CosmosClient } from '@azure/cosmos';
import { DefaultAzureCredential, DeviceCodeCredential } from '@azure/identity';

const LIMIT_BYTES = 22_000_000_000;
const MAX_METRIC_AGE_MS = 15 * 60 * 1000;
const ARM_VERSION = '2023-11-15';
const METRICS_VERSION = '2023-10-01';
const ARM_ROOT = 'https://management.azure.com';

export class MarketScanSafetyError extends Error {}

export function parseStorageMetrics(payload, now = Date.now()) {
  let total = 0;
  for (const name of ['DataUsageV2', 'IndexUsageV2']) {
    const metric = payload?.value?.find((item) => item.name?.value === name);
    if (!metric?.timeseries?.length) throw new Error(`Missing Azure Monitor metric ${name}`);
    if (metric.timeseries.length >= 10000) throw new Error(`Azure Monitor metric ${name} may be truncated`);
    for (const series of metric.timeseries) {
      const points = (series.data || []).filter((point) => Number.isFinite(point.maximum) && point.maximum >= 0);
      points.sort((a, b) => Date.parse(b.timeStamp) - Date.parse(a.timeStamp));
      const point = points[0];
      const age = point ? now - Date.parse(point.timeStamp) : NaN;
      if (!Number.isFinite(age) || age < -60000 || age > MAX_METRIC_AGE_MS) {
        throw new Error(`Azure Monitor metric ${name} is unavailable or stale`);
      }
      total += point.maximum;
    }
  }
  return total;
}

export function createWriteGuard({ verify, measure, now = Date.now }) {
  let checkedAt = 0;
  let usage = 0;
  let pendingBytes = 0;
  return async (bytes) => {
    try {
      if (!checkedAt || now() - checkedAt > 30000) {
        await verify();
        usage = await measure();
        checkedAt = now();
      }
      pendingBytes += bytes * 4 + 4096;
      if (usage + pendingBytes >= LIMIT_BYTES) throw new Error('Cosmos storage safety threshold reached; writes stopped');
    } catch (error) {
      throw new MarketScanSafetyError(error.message || String(error));
    }
  };
}

function config() {
  const connectionString = process.env.MARKET_SCAN_COSMOS_CONNECTION_STRING;
  const resourceId = process.env.MARKET_SCAN_COSMOS_RESOURCE_ID;
  const database = process.env.MARKET_SCAN_COSMOS_DATABASE || 'stocktracker';
  const container = process.env.MARKET_SCAN_COSMOS_CONTAINER || 'cache';
  if (!connectionString || !resourceId) throw new Error('Set MARKET_SCAN_COSMOS_CONNECTION_STRING and MARKET_SCAN_COSMOS_RESOURCE_ID');
  if (!/^\/subscriptions\/[^/]+\/resourceGroups\/[^/]+\/providers\/Microsoft\.DocumentDB\/databaseAccounts\/[^/]+$/i.test(resourceId)) {
    throw new Error('Invalid MARKET_SCAN_COSMOS_RESOURCE_ID');
  }
  return { connectionString, resourceId, database, container };
}

async function armGet(credential, url, allow404 = false) {
  if (new URL(url).origin !== ARM_ROOT) throw new Error('Invalid Azure management URL');
  const token = await credential.getToken('https://management.azure.com/.default');
  if (!token?.token) throw new Error('Unable to obtain Azure management token');
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token.token}` },
    signal: AbortSignal.timeout(20000)
  });
  if (allow404 && response.status === 404) return null;
  if (!response.ok) {
    let detail = '';
    if (response.headers.get('content-type')?.includes('application/json')) {
      const body = await response.json();
      const code = body?.error?.code;
      if (typeof code === 'string' && /^[A-Za-z0-9._-]+$/.test(code)) detail = `, ${code}`;
    }
    throw new Error(`Azure management request failed (HTTP ${response.status}${detail})`);
  }
  return response.json();
}

async function armList(credential, url) {
  const items = [];
  while (url) {
    const page = await armGet(credential, url);
    if (!Array.isArray(page.value)) throw new Error('Invalid Azure management list response');
    items.push(...page.value);
    url = page.nextLink || null;
  }
  return items;
}

function throughputValue(response) {
  if (!response) return 0;
  const resource = response.properties?.resource;
  const value = resource?.autoscaleSettings?.maxThroughput ?? resource?.throughput;
  if (!Number.isFinite(value) || value <= 0) throw new Error('Unable to verify provisioned Cosmos throughput');
  return value;
}

export function tenantFromChallenge(challenge) {
  const match = String(challenge || '').match(/authorization_uri="([^"]+)"/i);
  if (!match) throw new Error('Azure did not provide a tenant-specific authentication challenge');
  const authority = new URL(match[1]);
  const tenant = authority.pathname.split('/').filter(Boolean)[0];
  if (authority.protocol !== 'https:' || !['login.windows.net', 'login.microsoftonline.com'].includes(authority.hostname)
      || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(tenant || '')) {
    throw new Error('Azure provided an invalid tenant authentication challenge');
  }
  return tenant;
}

function deviceCredential(settings) {
  let credentialPromise;
  return {
    async getToken(...args) {
      if (!credentialPromise) {
        credentialPromise = (async () => {
          const response = await fetch(`${ARM_ROOT}${settings.resourceId}?api-version=${ARM_VERSION}`, {
            signal: AbortSignal.timeout(20000)
          });
          if (response.status !== 401) throw new Error(`Unable to discover Azure tenant (HTTP ${response.status})`);
          const tenantId = tenantFromChallenge(response.headers.get('www-authenticate'));
          return new DeviceCodeCredential({ tenantId, userPromptCallback: (info) => console.log(info.message) });
        })();
      }
      return (await credentialPromise).getToken(...args);
    }
  };
}

async function verifyAccount(credential, settings) {
  const accountUrl = `${ARM_ROOT}${settings.resourceId}`;
  const account = await armGet(credential, `${accountUrl}?api-version=${ARM_VERSION}`);
  if (account.properties?.enableFreeTier !== true) throw new Error('Cosmos free tier is not enabled on this account');
  if (account.kind !== 'GlobalDocumentDB' || (account.properties?.capabilities || [])
    .some((capability) => ['EnableMongo', 'EnableGremlin', 'EnableTable'].includes(capability.name))) {
    throw new Error('Only Cosmos DB for NoSQL accounts are supported by this guard');
  }
  if ((account.properties?.capabilities || []).some((capability) => capability.name === 'EnableServerless')) {
    throw new Error('Serverless Cosmos accounts are not supported by this guard');
  }
  const endpoint = settings.connectionString.match(/(?:^|;)AccountEndpoint=([^;]+)/i)?.[1];
  if (!endpoint || !account.properties.documentEndpoint
      || new URL(endpoint).hostname !== new URL(account.properties.documentEndpoint).hostname) {
    throw new Error('Cosmos connection string and Azure resource ID refer to different accounts');
  }
  const regions = account.properties.locations?.length;
  if (!Number.isInteger(regions) || regions < 1) throw new Error('Unable to verify Cosmos region count');
  const databases = await armList(credential, `${accountUrl}/sqlDatabases?api-version=${ARM_VERSION}`);
  let throughput = 0;
  for (const database of databases) {
    const dbUrl = `${accountUrl}/sqlDatabases/${encodeURIComponent(database.name)}`;
    throughput += throughputValue(await armGet(credential, `${dbUrl}/throughputSettings/default?api-version=${ARM_VERSION}`, true));
    const containers = await armList(credential, `${dbUrl}/containers?api-version=${ARM_VERSION}`);
    if (containers.length > 25) throw new Error('More than 25 containers in a database are not supported by this guard');
    for (const container of containers) {
      throughput += throughputValue(await armGet(credential,
        `${dbUrl}/containers/${encodeURIComponent(container.name)}/throughputSettings/default?api-version=${ARM_VERSION}`, true));
    }
  }
  if (throughput === 0 || throughput * regions > 1000) {
    throw new Error(`Cosmos provisioned throughput is not within the free-tier limit (${throughput} RU/s across ${regions} regions)`);
  }
  return { throughput, regions, billableThroughput: throughput * regions };
}

async function storageUsage(credential, settings) {
  const end = new Date();
  const start = new Date(end.getTime() - 30 * 60 * 1000);
  const query = new URLSearchParams({
    'api-version': METRICS_VERSION,
    metricnamespace: 'Microsoft.DocumentDB/databaseAccounts',
    metricnames: 'DataUsageV2,IndexUsageV2',
    interval: 'PT5M',
    aggregation: 'Maximum',
    timespan: `${start.toISOString()}/${end.toISOString()}`,
    $filter: "DatabaseName eq '*' and CollectionName eq '*' and Region eq '*'",
    top: '10000'
  });
  const url = `${ARM_ROOT}${settings.resourceId}/providers/Microsoft.Insights/metrics?${query}`;
  // Azure Monitor intermittently returns 404 for this existing account.
  for (const wait of [1000, 3000, 7000]) {
    const result = await armGet(credential, url, true);
    if (result !== null) return parseStorageMetrics(result);
    await delay(wait);
  }
  const result = await armGet(credential, url);
  return parseStorageMetrics(result);
}

export function createMarketScanStorage(directory) {
  if (process.env.MARKET_SCAN_STORAGE === 'local') return createLocalStorage(directory);
  const settings = config();
  const credential = process.env.MARKET_SCAN_AZURE_DEVICE_LOGIN === '1'
    ? deviceCredential(settings)
    : new DefaultAzureCredential();
  const container = new CosmosClient(settings.connectionString).database(settings.database).container(settings.container);
  const checkWrite = createWriteGuard({
    verify: () => verifyAccount(credential, settings),
    measure: () => storageUsage(credential, settings)
  });
  return {
    async inspect() {
      const account = await verifyAccount(credential, settings);
      const storageBytes = await storageUsage(credential, settings);
      if (storageBytes >= LIMIT_BYTES) throw new Error('Cosmos storage safety threshold reached; writes stopped');
      const { resource } = await container.read();
      if (!resource || resource.partitionKey?.paths?.length !== 1 || resource.partitionKey.paths[0] !== '/pk') {
        throw new Error('Market scan container must exist and use partition key /pk');
      }
      return { ...account, storageBytes, storageLimitBytes: LIMIT_BYTES };
    },
    async read(id) {
      try {
        const { resource } = await container.item(id, id).read();
        return resource?.payload ?? null;
      } catch (error) {
        if (error.code === 404) return null;
        throw error;
      }
    },
    async write(id, payload) {
      const doc = { id, pk: id, payload };
      await checkWrite(Buffer.byteLength(JSON.stringify(doc)));
      await container.items.upsert(doc);
    },
    async lock() {
      const id = 'market-scan-lock';
      await checkWrite(4096);
      try {
        await container.items.create({ id, pk: id, createdAt: new Date().toISOString(), ttl: 86400 });
      } catch (error) {
        if (error.code === 409) throw new Error('A market scan lock already exists');
        throw error;
      }
      return async () => { await container.item(id, id).delete(); };
    }
  };
}

function createLocalStorage(directory) {
  async function file(id) {
    await fs.mkdir(directory, { recursive: true });
    return path.join(directory, `${id}.json`);
  }
  return {
    async read(id) {
      try {
        return JSON.parse(await fs.readFile(await file(id), 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
    async write(id, payload) {
      const target = await file(id);
      const temporary = `${target}.${process.pid}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(payload), { mode: 0o600 });
      await fs.rename(temporary, target);
    },
    async lock() {
      const target = await file('market-scan-lock');
      let handle;
      try {
        handle = await fs.open(target, 'wx', 0o600);
      } catch (error) {
        if (error.code === 'EEXIST') throw new Error(`A market scan lock exists at ${target}`);
        throw error;
      }
      await handle.writeFile(`${process.pid}\n`);
      return async () => { await handle.close(); await fs.unlink(target); };
    }
  };
}
