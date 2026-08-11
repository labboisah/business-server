import { type FormEvent, useEffect, useRef, useState } from 'react';
import { ServerConnectionIndicator, SynchronizationStatusIndicator } from '@marketlens/ui';
import logoBlue from '../assets/marketlens-blue.png';

type ActivationStatus = {
  status: string;
  deviceUuid?: string;
  deviceName?: string;
  operatingSystem?: string;
  appVersion?: string;
  businessName?: string;
  branchName?: string;
  subscriptionState?: string;
  activatedAt?: string;
};
type View = 'dashboard' | 'performance' | 'reports' | 'synchronization';
type ShopApi = typeof window.marketlensShop;
const shopApi = createShopApi();

const dashboardCards = [
  'Today\'s sales', 'Expenses', 'Gross profit', 'Estimated net profit', 'Customer debt',
  'Supplier balance', 'Stock value', 'Low-stock count', 'Open cashier shifts', 'Cashier shortages',
  'Services in progress', 'Service revenue', 'Pending staff earnings', 'Last Platform synchronization', 'Authorized Client Apps',
];

const reports = [
  'Daily sales', 'Sales by product', 'Sales by category', 'Sales by cashier', 'Payment breakdown',
  'Inventory', 'Stock movement', 'Purchases', 'Customer debt', 'Supplier balances', 'Expenses',
  'Cashier settlements', 'Service revenue', 'Service staff performance', 'Revenue allocations',
  'Staff earnings', 'Staff settlements',
];

const reportTypeByLabel: Record<string, string> = {
  'Daily sales': 'daily-sales', 'Sales by product': 'sales-by-product', 'Sales by category': 'sales-by-category', 'Sales by cashier': 'sales-by-cashier', 'Payment breakdown': 'payment-breakdown', Inventory: 'inventory', 'Stock movement': 'stock-movement', Purchases: 'purchases', 'Customer debt': 'customer-debt', 'Supplier balances': 'supplier-balances', Expenses: 'expenses', 'Cashier settlements': 'cashier-settlements', 'Service revenue': 'service-revenue', 'Service staff performance': 'service-staff-performance', 'Revenue allocations': 'revenue-allocations', 'Staff earnings': 'staff-earnings', 'Staff settlements': 'staff-settlements',
};

const navigation: Array<[View, string]> = [
  ['dashboard', 'Overview'],
  ['performance', 'Staff performance'],
  ['reports', 'Reports'],
  ['synchronization', 'Synchronization'],
];

export function App() {
  const [activeView, setActiveView] = useState<View>('dashboard');
  const [selectedReport, setSelectedReport] = useState(reports[0]);
  const [accessToken, setAccessToken] = useState<string>();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();
  const [activation, setActivation] = useState<ActivationStatus>();
  const [activationLoading, setActivationLoading] = useState(true);
  const [dashboard, setDashboard] = useState<Record<string, unknown>>({});
  const [performance, setPerformance] = useState<Array<Record<string, unknown>>>([]);
  const [reportRows, setReportRows] = useState<Array<Record<string, unknown>>>([]);
  const [synchronization, setSynchronization] = useState<Record<string, unknown>>({});
  const inactivityTimer = useRef<ReturnType<typeof setTimeout>>();
  const today = new Date().toISOString().slice(0, 10);

  const loadActivation = async () => {
    setActivationLoading(true);
    try {
      setActivation(await shopApi.activation.status());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Activation status could not be loaded');
    } finally {
      setActivationLoading(false);
    }
  };

  useEffect(() => {
    void loadActivation();
  }, []);

  useEffect(() => {
    if (!accessToken) return;
    void shopApi.reporting.dashboard(accessToken, today).then(setDashboard).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Dashboard could not be loaded'));
  }, [accessToken, today]);

  useEffect(() => {
    if (!accessToken || activeView === 'dashboard') return;
    if (activeView === 'synchronization') { void shopApi.synchronization.status(accessToken).then(setSynchronization).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Synchronization status could not be loaded')); return; }
    const filters = { from: today, to: today };
    const request = activeView === 'performance'
      ? shopApi.reporting.staffPerformance(accessToken, filters).then(setPerformance)
      : shopApi.reporting.report(accessToken, reportTypeByLabel[selectedReport], filters).then(setReportRows);
    void request.catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Report could not be loaded'));
  }, [accessToken, activeView, selectedReport, today]);

  useEffect(() => {
    if (!accessToken) return;
    const resetLockTimer = () => {
      if (inactivityTimer.current) clearTimeout(inactivityTimer.current);
      inactivityTimer.current = setTimeout(() => { setAccessToken(undefined); setPassword(''); setError('Application locked after inactivity. Sign in to continue.'); }, 15 * 60 * 1000);
    };
    const events: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'touchstart'];
    events.forEach((event) => window.addEventListener(event, resetLockTimer));
    resetLockTimer();
    return () => { events.forEach((event) => window.removeEventListener(event, resetLockTimer)); if (inactivityTimer.current) clearTimeout(inactivityTimer.current); };
  }, [accessToken]);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    const result = await shopApi.authentication.login(username, password);
    if (!result.authenticated || !result.accessToken) { setError('Login was rejected or this account lacks access.'); return; }
    setAccessToken(result.accessToken);
  }

  const activated = activation?.status === 'activated' || activation?.status === 'ready';
  if (activationLoading) return <LoadingScreen />;
  if (!activated) return <ActivationPage activation={activation} onActivated={loadActivation} />;
  if (!accessToken) return <Login activation={activation} username={username} password={password} error={error} onUsername={setUsername} onPassword={setPassword} onSubmit={login} />;

  return (
    <main className="ml-page-shell min-h-screen text-foreground">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-6 py-4">
          <div className="flex items-center gap-3">
            <img src={logoBlue} alt="MarketLens" className="h-10 w-10 rounded-md bg-white object-contain p-1 shadow-sm" />
            <div>
              <p className="text-xs font-semibold uppercase tracking-normal text-accent">Shop Server</p>
              <h1 className="text-xl font-bold">Local operations</h1>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="rounded-md border border-border bg-surface-muted px-3 py-2 text-sm font-medium text-muted">{activation?.branchName ?? 'Main Branch'}</span>
            <ServerConnectionIndicator state="connected" />
            <SynchronizationStatusIndicator state="delayed" />
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-7xl gap-6 p-6 lg:grid-cols-[14rem_1fr]">
        <aside className="rounded-lg border border-border bg-surface p-3 shadow-sm">
          <nav className="grid gap-1" aria-label="Shop administration">
            {navigation.map(([view, label]) => (
              <button key={view} className={`rounded-md px-3 py-2 text-left text-sm font-semibold transition ${activeView === view ? 'bg-primary text-white shadow-sm' : 'text-foreground hover:bg-surface-muted'}`} onClick={() => setActiveView(view)}>
                {label}
              </button>
            ))}
          </nav>
          <div className="mt-5 border-t border-border pt-4 text-sm text-muted">
            <p className="font-semibold text-foreground">{activation?.businessName ?? 'MarketLens Business'}</p>
            <p className="mt-1">{activation?.deviceName}</p>
          </div>
        </aside>

        <section>
          {error && <p className="mb-3 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
          {activeView === 'dashboard' && <Dashboard data={dashboard} />}
          {activeView === 'performance' && <StaffPerformance rows={performance} />}
          {activeView === 'reports' && <Reports accessToken={accessToken} rows={reportRows} selectedReport={selectedReport} onSelectReport={setSelectedReport} />}
          {activeView === 'synchronization' && <Synchronization accessToken={accessToken} data={synchronization} onRefresh={() => shopApi.synchronization.status(accessToken).then(setSynchronization)} />}
        </section>
      </div>
    </main>
  );
}

function LoadingScreen() {
  return <main className="ml-page-shell grid min-h-screen place-items-center p-6"><div className="ml-card w-full max-w-sm p-6 text-center"><img src={logoBlue} alt="MarketLens" className="mx-auto h-12 w-12 object-contain" /><p className="mt-4 text-sm font-semibold text-muted">Preparing local server...</p></div></main>;
}

function ActivationPage({ activation, onActivated }: { activation?: ActivationStatus; onActivated: () => Promise<void> }) {
  const [platformUrl, setPlatformUrl] = useState('http://localhost:8000');
  const [activationCode, setActivationCode] = useState('');
  const [connection, setConnection] = useState<{ success: boolean; reason?: string }>();
  const [busy, setBusy] = useState<'test' | 'activate'>();
  const [message, setMessage] = useState<string>();

  const testConnection = async () => {
    setBusy('test');
    setMessage(undefined);
    try {
      const result = await shopApi.activation.testPlatformConnection(platformUrl);
      setConnection(result);
      if (!result.success) setMessage(result.reason ?? 'Platform connection failed.');
    } finally {
      setBusy(undefined);
    }
  };

  const activate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy('activate');
    setMessage(undefined);
    try {
      const result = await shopApi.activation.complete({ activationCode, platformBaseUrl: platformUrl });
      if (!result.success) { setMessage(result.reason ?? 'Activation was not accepted.'); return; }
      await onActivated();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'An unexpected error occurred during activation.');
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <main className="activation-shell min-h-screen text-foreground">
      <section className="mx-auto grid min-h-screen max-w-7xl items-center gap-8 px-6 py-10 lg:grid-cols-[1fr_26rem]">
        <div>
          <div className="flex items-center gap-3">
            <img src={logoBlue} alt="MarketLens" className="h-14 w-14 rounded-lg bg-white object-contain p-2 shadow" />
            <div>
              <p className="text-sm font-bold uppercase tracking-normal text-accent">MarketLens Shop Server</p>
              <h1 className="mt-1 text-4xl font-bold leading-tight text-primary">Activate this local server</h1>
            </div>
          </div>
          <p className="mt-5 max-w-2xl text-lg text-muted">Connect this computer to the Platform before local shop operations begin. Activation links the branch, enables synchronization, and keeps operational writes inside the Shop Server.</p>

          <div className="mt-8 grid gap-3 md:grid-cols-3">
            {['Platform link', 'Activation code', 'Local operations'].map((label, index) => (
              <article className="ml-card p-4" key={label}>
                <p className="text-xs font-bold uppercase text-teal">{`Step ${index + 1}`}</p>
                <h2 className="mt-2 font-semibold">{label}</h2>
                <p className="mt-2 text-sm text-muted">{index === 0 ? 'Confirm the Platform endpoint.' : index === 1 ? 'Enter the branch activation code.' : 'Sign in after activation succeeds.'}</p>
              </article>
            ))}
          </div>
        </div>

        <form className="ml-card p-6 shadow-lg" onSubmit={activate}>
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold uppercase text-accent">First run</p>
              <h2 className="mt-1 text-xl font-bold">Server activation</h2>
            </div>
            <span className="rounded-md bg-warning/10 px-3 py-1 text-xs font-bold uppercase text-warning">{activation?.status ?? 'not initialized'}</span>
          </div>

          <label className="mt-5 block text-sm font-semibold">Platform URL<input className="ml-field mt-2 w-full" value={platformUrl} onChange={(event) => setPlatformUrl(event.target.value)} placeholder="http://localhost:8000" /></label>
          <button className="mt-3 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm font-semibold text-primary transition hover:bg-surface-muted" type="button" onClick={() => void testConnection()} disabled={busy === 'test'}>{busy === 'test' ? 'Testing...' : 'Test Platform connection'}</button>
          {connection && <p className={`mt-2 text-sm font-medium ${connection.success ? 'text-success' : 'text-danger'}`}>{connection.success ? 'Platform connection is reachable.' : connection.reason}</p>}

          <label className="mt-5 block text-sm font-semibold">Activation code<input className="ml-field mt-2 w-full" value={activationCode} onChange={(event) => setActivationCode(event.target.value)} autoComplete="one-time-code" placeholder="Paste activation code" /></label>
          {message && <p className="mt-3 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">{message}</p>}
          <button className="mt-5 w-full rounded-md bg-primary px-3 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-accent" type="submit" disabled={busy === 'activate'}>{busy === 'activate' ? 'Activating...' : 'Activate server'}</button>

          <dl className="mt-6 grid gap-3 border-t border-border pt-5 text-sm">
            <Info label="Device" value={activation?.deviceName} />
            <Info label="Device UUID" value={activation?.deviceUuid} />
            <Info label="Version" value={activation?.appVersion} />
          </dl>
        </form>
      </section>
    </main>
  );
}

function Login({ activation, username, password, error, onUsername, onPassword, onSubmit }: { activation?: ActivationStatus; username: string; password: string; error?: string; onUsername: (value: string) => void; onPassword: (value: string) => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  return <main className="ml-page-shell grid min-h-screen place-items-center p-6 text-foreground"><form className="ml-card w-full max-w-sm p-6 shadow-lg" onSubmit={onSubmit}><img src={logoBlue} alt="MarketLens" className="h-12 w-12 object-contain" /><p className="mt-5 text-sm font-semibold uppercase text-accent">Shop Server</p><h1 className="mt-1 text-2xl font-bold">Sign in</h1><p className="mt-2 text-sm text-muted">{activation?.businessName ?? 'MarketLens'} / {activation?.branchName ?? 'Activated branch'}</p><label className="mt-5 block text-sm font-medium">Username<input className="ml-field mt-1 w-full" value={username} onChange={(event) => onUsername(event.target.value)} autoComplete="username" /></label><label className="mt-3 block text-sm font-medium">Password<input className="ml-field mt-1 w-full" type="password" value={password} onChange={(event) => onPassword(event.target.value)} autoComplete="current-password" /></label>{error && <p className="mt-3 text-sm text-danger">{error}</p>}<button className="mt-5 w-full rounded-md bg-primary px-3 py-2.5 text-sm font-semibold text-white transition hover:bg-accent" type="submit">Sign in</button></form></main>;
}

function Dashboard({ data }: { data: Record<string, unknown> }) {
  return <>
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 className="text-2xl font-bold">Today at a glance</h2><p className="text-sm text-muted">Securely derived from the local ledger and operational records.</p></div>
      <input aria-label="Dashboard date" className="ml-field" type="date" defaultValue={new Date().toISOString().slice(0, 10)} />
    </div>
    <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {dashboardCards.map((label) => <article key={label} className="ml-card p-4"><p className="text-sm text-muted">{label}</p><p className="mt-2 text-2xl font-bold tabular-nums text-primary">{display(data[dashboardKey(label)])}</p></article>)}
    </div>
    <div className="mt-5 grid gap-4 xl:grid-cols-2">
      <article className="ml-card p-5"><h3 className="font-semibold">Payment breakdown</h3><p className="mt-3 text-sm text-muted">Cash, bank, POS, mobile money, and credit totals appear here after authorized data retrieval.</p></article>
      <article className="ml-card p-5"><h3 className="font-semibold">Synchronization</h3><p className="mt-3 text-sm text-muted">Last Platform synchronization and pending local synchronization records appear here.</p></article>
    </div>
  </>;
}

function StaffPerformance({ rows }: { rows: Array<Record<string, unknown>> }) {
  return <>
    <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-2xl font-bold">Staff performance</h2><p className="text-sm text-muted">Sales, service delivery, cash variance, and operational activity.</p></div><DateRange /></div>
    <div className="ml-card mt-5 overflow-x-auto p-0">
      <table className="ml-table w-full min-w-[48rem] text-left text-sm"><thead><tr>{['Staff', 'Sales value', 'Services completed', 'Outstanding earnings', 'Cash variance', 'Review indicators'].map((header) => <th className="px-4 py-3 font-medium" key={header}>{header}</th>)}</tr></thead><tbody>{rows.length === 0 ? <tr><td colSpan={6} className="px-4 py-8 text-center text-muted">No staff activity exists in this date range.</td></tr> : rows.map((row) => <tr key={String(row.staffUserUuid)}><td className="px-4 py-3">{display(row.staffName)}</td><td className="px-4 py-3">{display(row.salesValue)}</td><td className="px-4 py-3">{display(row.servicesCompleted)}</td><td className="px-4 py-3">{display(row.outstandingEarnings)}</td><td className="px-4 py-3">{display(row.cashVariance)}</td><td className="px-4 py-3">{Array.isArray(row.indicators) ? row.indicators.join(', ') : '--'}</td></tr>)}</tbody></table>
    </div>
  </>;
}

function Reports({ accessToken, rows, selectedReport, onSelectReport }: { accessToken: string; rows: Array<Record<string, unknown>>; selectedReport: string; onSelectReport: (value: string) => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const exportReport = (format: 'csv' | 'pdf') => void shopApi.reporting.export(accessToken, reportTypeByLabel[selectedReport], { from: today, to: today }, format);
  return <>
    <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-2xl font-bold">Local reports</h2><p className="text-sm text-muted">Exportable local operational reports for this Shop App branch.</p></div><DateRange /></div>
    <div className="mt-5 grid gap-4 lg:grid-cols-[17rem_1fr]">
      <div className="ml-card grid max-h-[34rem] gap-1 overflow-y-auto p-2">{reports.map((report) => <button key={report} onClick={() => onSelectReport(report)} className={`rounded-md px-3 py-2 text-left text-sm font-semibold ${selectedReport === report ? 'bg-primary text-white' : 'hover:bg-surface-muted'}`}>{report}</button>)}</div>
      <article className="ml-card p-5"><div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-semibold">{selectedReport}</h3><div className="flex gap-2"><button onClick={() => exportReport('csv')} className="rounded-md border border-border px-3 py-2 text-sm font-semibold">Export CSV</button><button onClick={() => exportReport('pdf')} className="rounded-md border border-border px-3 py-2 text-sm font-semibold">Queue PDF</button></div></div>{rows.length === 0 ? <p className="mt-10 text-center text-sm text-muted">No records match this report filter.</p> : <pre className="mt-4 max-h-[28rem] overflow-auto rounded-md bg-surface-muted p-3 text-xs">{JSON.stringify(rows, null, 2)}</pre>}</article>
    </div>
  </>;
}

function Synchronization({ accessToken, data, onRefresh }: { accessToken: string; data: Record<string, unknown>; onRefresh: () => Promise<void> }) {
  const retry = async (queueUuid?: string) => { await shopApi.synchronization.retry(accessToken, queueUuid); await onRefresh(); };
  const metrics = [['Platform status', data.platformConnectivity], ['Last successful sync', data.lastSynchronization], ['Last push', data.lastPush], ['Last pull', data.lastPull], ['Pending records', data.pendingRecords], ['Failed records', data.failedRecords], ['Conflict records', data.conflictRecords], ['Protocol version', data.protocolVersion], ['Device status', data.deviceStatus]];
  const failures = Array.isArray(data.failures) ? data.failures as Array<Record<string, unknown>> : [];
  const conflicts = Array.isArray(data.conflicts) ? data.conflicts as Array<Record<string, unknown>> : [];
  return <><div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-2xl font-bold">Synchronization</h2><p className="text-sm text-muted">Signed, queued synchronization with the Platform.</p></div><button onClick={() => void retry()} className="rounded-md border border-border bg-surface px-3 py-2 text-sm font-semibold">Retry eligible records</button></div><div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{metrics.map(([label, value]) => <article key={label} className="ml-card p-4"><p className="text-sm text-muted">{label}</p><p className="mt-2 font-semibold text-primary">{display(value)}</p></article>)}</div><div className="mt-5 grid gap-4 xl:grid-cols-2"><article className="ml-card p-5"><h3 className="font-semibold">Recent failures</h3>{failures.length === 0 ? <p className="mt-3 text-sm text-muted">No failed synchronization records.</p> : failures.map((failure) => <div key={String(failure.queueUuid)} className="mt-3 border-t border-border pt-3 text-sm"><p>{display(failure.errorCode)}</p><p className="text-muted">{display(failure.detail)}</p><button onClick={() => void retry(String(failure.queueUuid))} className="mt-2 font-semibold text-accent">Retry record</button></div>)}</article><article className="ml-card p-5"><h3 className="font-semibold">Open conflicts</h3>{conflicts.length === 0 ? <p className="mt-3 text-sm text-muted">No open conflicts.</p> : conflicts.map((conflict) => <div key={String(conflict.uuid)} className="mt-3 border-t border-border pt-3 text-sm"><p>{display(conflict.aggregateType)} / {display(conflict.aggregateUuid)}</p><p className="text-muted">{display(conflict.rule)}</p></div>)}</article></div></>;
}

function DateRange() { return <div className="flex gap-2"><input aria-label="From date" className="ml-field" type="date" /><input aria-label="To date" className="ml-field" type="date" /></div>; }
function Info({ label, value }: { label: string; value?: string }) { return <div><dt className="text-xs font-semibold uppercase text-muted">{label}</dt><dd className="mt-1 break-words font-medium text-primary">{value ?? '--'}</dd></div>; }
function display(value: unknown) { return value === undefined || value === null || value === '' ? '--' : String(value); }
function dashboardKey(label: string) { return ({ "Today's sales": 'todaySales', Expenses: 'expenses', 'Gross profit': 'grossProfit', 'Estimated net profit': 'estimatedNetProfit', 'Customer debt': 'customerDebt', 'Supplier balance': 'supplierBalance', 'Stock value': 'stockValue', 'Low-stock count': 'lowStockCount', 'Open cashier shifts': 'openCashierShifts', 'Cashier shortages': 'cashierShortages', 'Services in progress': 'servicesInProgress', 'Service revenue': 'serviceRevenue', 'Pending staff earnings': 'pendingStaffEarnings', 'Last Platform synchronization': 'lastPlatformSynchronization', 'Authorized Client Apps': 'authorizedClientApps' } as Record<string, string>)[label]; }

function createShopApi(): ShopApi {
  if (window.marketlensShop) return window.marketlensShop;

  const configuredApiBaseUrl = (import.meta.env.VITE_SHOP_LOCAL_API_BASE_URL as string | undefined)?.trim().replace(/\/$/, '');
  const apiBaseUrl = configuredApiBaseUrl ?? '';
  const request = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const endpoint = `${apiBaseUrl}${path}`;
    let response: Response;
    try {
      response = await fetch(endpoint, {
        ...init,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(init?.headers ?? {}),
        },
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'network request failed';
      throw new Error(`Could not reach the local Shop Server API at ${endpoint}. Start the Electron app or local API server, then try again. Detail: ${detail}`);
    }
    const payload = await response.json().catch(() => ({})) as { success?: boolean; data?: T; error?: { message?: string }; message?: string };
    if (!response.ok || payload.success === false) {
      throw new Error(payload.error?.message ?? payload.message ?? `Local server request failed with ${response.status}`);
    }
    return (payload.data ?? payload) as T;
  };
  const withAuth = (accessToken: string) => ({ Authorization: `Bearer ${accessToken}` });
  const query = (params: Record<string, string | undefined>) => {
    const search = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => { if (value) search.set(key, value); });
    const serialized = search.toString();
    return serialized ? `?${serialized}` : '';
  };
  const unavailable = async () => { throw new Error('This action is available in the Electron app window.'); };

  return {
    appName: 'MarketLens Shop App',
    security: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
    system: {
      ping: async () => 'pong',
    },
    activation: {
      status: () => request<ActivationStatus>('/api/v1/activation/status'),
      testPlatformConnection: (platformBaseUrl) => request<{ success: boolean; reason?: string }>('/api/v1/platform/connection-test', {
        method: 'POST',
        body: JSON.stringify({ platformBaseUrl }),
      }).catch((error: unknown) => ({ success: false, reason: error instanceof Error ? error.message : 'Unable to reach Platform' })),
      complete: (input) => request<{ success: boolean; status: string; reason?: string }>('/api/v1/activation/complete', {
        method: 'POST',
        body: JSON.stringify(input),
      }).then(() => ({ success: true, status: 'activated' })).catch((error: unknown) => ({ success: false, status: 'awaiting_activation', reason: error instanceof Error ? error.message : 'Activation failed' })),
    },
    authentication: {
      login: (username, password) => request<{ authenticated: boolean; accessToken?: string }>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identity: username, password }),
      }),
    },
    reporting: {
      dashboard: (accessToken, date) => request<Record<string, unknown>>(`/api/v1/dashboard/local${query({ date })}`, { headers: withAuth(accessToken) }),
      staffPerformance: (accessToken, filters) => request<Array<Record<string, unknown>>>(`/api/v1/reports/staff-performance${query(filters)}`, { headers: withAuth(accessToken) }),
      report: (accessToken, type, filters) => request<Array<Record<string, unknown>>>(`/api/v1/reports/${type}${query(filters)}`, { headers: withAuth(accessToken) }),
      export: (accessToken, type, filters, format) => request<{ uuid: string; status: string }>(`/api/v1/reports/${type}/exports`, {
        method: 'POST',
        headers: withAuth(accessToken),
        body: JSON.stringify({ filters, format }),
      }),
    },
    synchronization: {
      status: unavailable,
      retry: unavailable,
    },
    backup: {
      create: unavailable,
      maintain: unavailable,
      restore: unavailable,
    },
    deployment: {
      networkStatus: unavailable,
      testNetwork: unavailable,
      checkUpdates: unavailable,
      shutdown: unavailable,
    },
  };
}
