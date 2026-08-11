import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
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
type View =
  | 'dashboard'
  | 'sales' | 'cashier-shifts' | 'expenses'
  | 'products' | 'inventory' | 'purchases'
  | 'customers' | 'suppliers'
  | 'users'
  | 'reports' | 'performance' | 'synchronization';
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

type NavGroup = { label: string; items: Array<[View, string]> };
const navGroups: NavGroup[] = [
  { label: 'Overview',      items: [['dashboard', 'Dashboard']] },
  { label: 'Operations',    items: [['sales', 'Sales'], ['cashier-shifts', 'Cashier Shifts'], ['expenses', 'Expenses']] },
  { label: 'Catalog',       items: [['products', 'Products'], ['inventory', 'Inventory'], ['purchases', 'Purchases']] },
  { label: 'People',        items: [['customers', 'Customers'], ['suppliers', 'Suppliers']] },
  { label: 'Admin',         items: [['users', 'Users & Roles']] },
  { label: 'Analytics',     items: [['reports', 'Reports'], ['performance', 'Staff Performance'], ['synchronization', 'Synchronization']] },
];

export function App() {
  const [activeView, setActiveView] = useState<View>('dashboard');
  const [selectedReport, setSelectedReport] = useState(reports[0]);
  const [accessToken, setAccessToken] = useState<string>();
  const [refreshToken, setRefreshToken] = useState<string>();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string>();
  const [activation, setActivation] = useState<ActivationStatus>();
  const [activationLoading, setActivationLoading] = useState(true);
  const [dashboard, setDashboard] = useState<Record<string, unknown>>({});
  const [performance, setPerformance] = useState<Array<Record<string, unknown>>>([]);
  const [reportRows, setReportRows] = useState<Array<Record<string, unknown>>>([]);
  const [synchronization, setSynchronization] = useState<Record<string, unknown>>({});
  const [products, setProducts] = useState<Array<Record<string, unknown>>>([]);
  const [inventory, setInventory] = useState<Array<Record<string, unknown>>>([]);
  const [purchases, setPurchases] = useState<Array<Record<string, unknown>>>([]);
  const [customers, setCustomers] = useState<Array<Record<string, unknown>>>([]);
  const [suppliers, setSuppliers] = useState<Array<Record<string, unknown>>>([]);
  const [expenses, setExpenses] = useState<Array<Record<string, unknown>>>([]);
  const [sales, setSales] = useState<Array<Record<string, unknown>>>([]);
  const [cashierShifts, setCashierShifts] = useState<Array<Record<string, unknown>>>([]);
  const [users, setUsers] = useState<Array<Record<string, unknown>>>([]);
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
    const t = accessToken;
    const load = async () => {
      try {
        if (activeView === 'synchronization') { setSynchronization(await shopApi.synchronization.status(t)); return; }
        if (activeView === 'performance') { setPerformance(await shopApi.reporting.staffPerformance(t, { from: today, to: today })); return; }
        if (activeView === 'reports') { setReportRows(await shopApi.reporting.report(t, reportTypeByLabel[selectedReport], { from: today, to: today })); return; }
        if (activeView === 'products') { setProducts(await shopApi.catalog.listProducts(t)); return; }
        if (activeView === 'inventory') { setInventory(await shopApi.catalog.listInventory(t)); return; }
        if (activeView === 'purchases') { setPurchases(await shopApi.catalog.listPurchases(t)); return; }
        if (activeView === 'customers') { setCustomers(await shopApi.people.listCustomers(t)); return; }
        if (activeView === 'suppliers') { setSuppliers(await shopApi.people.listSuppliers(t)); return; }
        if (activeView === 'expenses') { setExpenses(await shopApi.operations.listExpenses(t, today)); return; }
        if (activeView === 'sales') { setSales(await shopApi.operations.searchSales(t, today)); return; }
        if (activeView === 'cashier-shifts') { setCashierShifts(await shopApi.operations.listCashierShifts(t)); return; }
        if (activeView === 'users') { setUsers(await shopApi.admin.listUsers(t)); return; }
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : 'Failed to load data');
      }
    };
    void load();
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
    if (result.refreshToken) setRefreshToken(result.refreshToken);
    shopApi.setSession(result.accessToken, result.refreshToken ?? '', () => { setAccessToken(undefined); setRefreshToken(undefined); setError('Session expired. Please sign in again.'); });
  }

  async function logout() {
    try {
      await shopApi.request('/api/v1/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${accessToken ?? ''}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken }) });
    } catch { /* session may already be expired */ }
    shopApi.clearSession();
    setAccessToken(undefined);
    setRefreshToken(undefined);
    setPassword('');
    setError(undefined);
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
            <button onClick={() => void logout()} className="rounded-md border border-border px-3 py-2 text-sm font-semibold text-muted hover:bg-surface-muted hover:text-danger transition">Sign out</button>
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-7xl gap-6 p-6 lg:grid-cols-[14rem_1fr]">
        <aside className="rounded-lg border border-border bg-surface p-3 shadow-sm">
          <nav className="grid gap-1" aria-label="Shop administration">
            {navGroups.map((group) => (
              <div key={group.label} className="mt-3 first:mt-0">
                <p className="mb-1 px-2 text-[10px] font-bold uppercase tracking-widest text-muted">{group.label}</p>
                {group.items.map(([view, label]) => (
                  <button key={view} className={`w-full rounded-md px-3 py-2 text-left text-sm font-semibold transition ${activeView === view ? 'bg-primary text-white shadow-sm' : 'text-foreground hover:bg-surface-muted'}`} onClick={() => setActiveView(view)}>
                    {label}
                  </button>
                ))}
              </div>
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
          {activeView === 'products' && <ProductsManager accessToken={accessToken} />}
          {activeView === 'inventory' && <ListView title="Inventory" description="Current stock levels by warehouse and product." columns={['productName','warehouseName','quantityOnHand','quantityReserved','quantityAvailable','reorderLevel']} rows={inventory} />}
          {activeView === 'purchases' && <PurchasesManager accessToken={accessToken} />}
          {activeView === 'customers' && <CustomersManager accessToken={accessToken} />}
          {activeView === 'suppliers' && <SuppliersManager accessToken={accessToken} />}
          {activeView === 'expenses' && <ListView title="Expenses" description={`Expenses for ${today}.`} columns={['categoryName','amount','description','status','createdByName','createdAt']} rows={expenses} />}
          {activeView === 'sales' && <ListView title="Sales" description={`Sales for ${today}.`} columns={['receiptNumber','customerName','totalAmount','paymentStatus','status','completedAt']} rows={sales} />}
          {activeView === 'cashier-shifts' && <ListView title="Cashier Shifts" description="Recent cashier shift records." columns={['cashierName','terminalName','status','openingCash','salesValue','expenses','openedAt','closedAt']} rows={cashierShifts} />}
          {activeView === 'users' && <UsersManager accessToken={accessToken} />}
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

// ---------------------------------------------------------------------------
// Generic utilities
// ---------------------------------------------------------------------------
function colLabel(col: string): string { return col.replace(/([A-Z])/g, ' $1').replace(/^./, (s) => s.toUpperCase()).trim(); }

function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 pt-16">
      <div className={`ml-card w-full ${wide ? 'max-w-2xl' : 'max-w-lg'} p-6 shadow-2xl`}>
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-lg font-bold">{title}</h3>
          <button onClick={onClose} className="rounded-md px-2 py-1 text-sm text-muted hover:bg-surface-muted">✕</button>
        </div>
        <div className="mt-4">{children}</div>
      </div>
    </div>
  );
}

function ConfirmDialog({ message, onConfirm, onCancel }: { message: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="ml-card w-full max-w-sm p-6 shadow-2xl">
        <p className="text-sm font-medium">{message}</p>
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onCancel} className="rounded-md border border-border px-4 py-2 text-sm font-semibold hover:bg-surface-muted">Cancel</button>
          <button onClick={onConfirm} className="rounded-md bg-danger px-4 py-2 text-sm font-semibold text-white hover:opacity-90">Confirm</button>
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block text-sm font-semibold">{label}<div className="mt-1">{children}</div></label>;
}

function ManagerHeader({ title, description, count, onNew }: { title: string; description: string; count: number; onNew: () => void }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 className="text-2xl font-bold">{title}</h2><p className="text-sm text-muted">{description}</p></div>
      <div className="flex items-center gap-3">
        <span className="rounded-md border border-border bg-surface-muted px-3 py-1.5 text-sm font-medium text-muted">{count} record{count !== 1 ? 's' : ''}</span>
        <button onClick={onNew} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-accent">+ New</button>
      </div>
    </div>
  );
}

function StatusBadge({ value }: { value: unknown }) {
  const s = String(value ?? '');
  const active = ['active', 'completed', 'paid', 'approved', '1', 'true'].some((k) => s.toLowerCase().includes(k));
  const warn = ['pending', 'draft', 'open'].some((k) => s.toLowerCase().includes(k));
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${active ? 'bg-success/10 text-success' : warn ? 'bg-warning/10 text-warning' : 'bg-surface-muted text-muted'}`}>{s || '--'}</span>;
}

function BoolBadge({ value, trueLabel = 'Yes', falseLabel = 'No' }: { value: unknown; trueLabel?: string; falseLabel?: string }) {
  const active = value === true || value === 1 || value === '1';
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${active ? 'bg-success/10 text-success' : 'bg-surface-muted text-muted'}`}>{active ? trueLabel : falseLabel}</span>;
}

function ListView({ title, description, columns, rows }: { title: string; description: string; columns: string[]; rows: Array<Record<string, unknown>> }) {
  return <>
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 className="text-2xl font-bold">{title}</h2><p className="text-sm text-muted">{description}</p></div>
      <span className="rounded-md border border-border bg-surface-muted px-3 py-1.5 text-sm font-medium text-muted">{rows.length} record{rows.length !== 1 ? 's' : ''}</span>
    </div>
    <div className="ml-card mt-5 overflow-x-auto p-0">
      <table className="ml-table w-full text-left text-sm">
        <thead><tr>{columns.map((col) => <th key={col} className="px-4 py-3 font-medium text-muted">{colLabel(col)}</th>)}</tr></thead>
        <tbody>
          {rows.length === 0
            ? <tr><td colSpan={columns.length} className="px-4 py-10 text-center text-muted">No records found.</td></tr>
            : rows.map((row, i) => (
              <tr key={String(row.uuid ?? i)}>
                {columns.map((col) => (
                  <td key={col} className="px-4 py-3">
                    {col === 'active' || col === 'isService' || col === 'isNonStock' || col === 'forcePasswordChange'
                      ? <BoolBadge value={row[col]} />
                      : col.toLowerCase().includes('status')
                      ? <StatusBadge value={row[col]} />
                      : display(row[col])
                    }
                  </td>
                ))}
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  </>;
}

// ---------------------------------------------------------------------------
// Products Manager
// ---------------------------------------------------------------------------
function ProductsManager({ accessToken }: { accessToken: string }) {
  const [items, setItems] = useState<Array<Record<string, unknown>>>([]);
  const [categories, setCategories] = useState<Array<{ uuid: string; name: string }>>([]);
  const [selected, setSelected] = useState<Record<string, unknown> | null>(null);
  const [mode, setMode] = useState<'create' | 'edit' | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [formError, setFormError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    const [prods, cats] = await Promise.all([
      shopApi.catalog.listProducts(accessToken),
      shopApi.request<Array<{ uuid: string; name: string }>>('/api/v1/products/categories', { headers: { Authorization: `Bearer ${accessToken}` } }),
    ]);
    setItems(prods); setCategories(cats);
  }, [accessToken]);

  useEffect(() => { void load(); }, [load]);

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setFormError(''); setLoading(true);
    const fd = new FormData(e.currentTarget);
    const body = { name: fd.get('name'), sku: fd.get('sku'), description: fd.get('description'), categoryUuid: fd.get('categoryUuid') || undefined, retailPrice: fd.get('retailPrice') || undefined, costPrice: fd.get('costPrice') || undefined, reorderLevel: fd.get('reorderLevel') || undefined, active: fd.get('active') === 'on' };
    try {
      if (mode === 'create') await shopApi.request('/api/v1/products', { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      else await shopApi.request(`/api/v1/products/${selected?.uuid}`, { method: 'PUT', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      setMode(null); setSelected(null); await load();
    } catch (err) { setFormError(err instanceof Error ? err.message : 'Save failed'); }
    finally { setLoading(false); }
  };

  const del = async (uuid: string) => {
    await shopApi.request(`/api/v1/products/${uuid}`, { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } });
    setConfirm(null); await load();
  };

  return <>
    <ManagerHeader title="Products" description="Product catalog." count={items.length} onNew={() => { setSelected(null); setMode('create'); }} />
    <div className="ml-card mt-5 overflow-x-auto p-0">
      <table className="ml-table w-full text-left text-sm">
        <thead><tr>{['SKU','Name','Category','Retail Price','Cost Price','Reorder','Active','Actions'].map((h) => <th key={h} className="px-4 py-3 font-medium text-muted">{h}</th>)}</tr></thead>
        <tbody>
          {items.length === 0 ? <tr><td colSpan={8} className="px-4 py-10 text-center text-muted">No products yet. Click <strong>+ New</strong> to add one.</td></tr>
            : items.map((row) => (
              <tr key={String(row.uuid)}>
                <td className="px-4 py-3 font-mono text-xs">{display(row.sku)}</td>
                <td className="px-4 py-3 font-medium">{display(row.name)}</td>
                <td className="px-4 py-3 text-muted">{display(row.categoryName)}</td>
                <td className="px-4 py-3">{display(row.retailPrice)}</td>
                <td className="px-4 py-3">{display(row.costPrice)}</td>
                <td className="px-4 py-3">{display(row.reorderLevel)}</td>
                <td className="px-4 py-3"><BoolBadge value={row.active} /></td>
                <td className="px-4 py-3">
                  <div className="flex gap-2">
                    <button onClick={() => { setSelected(row); setMode('edit'); }} className="rounded-md border border-border px-2 py-1 text-xs font-semibold hover:bg-surface-muted">Edit</button>
                    <button onClick={() => setConfirm(String(row.uuid))} className="rounded-md border border-danger/30 px-2 py-1 text-xs font-semibold text-danger hover:bg-danger/10">Deactivate</button>
                  </div>
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
    {mode && (
      <Modal title={mode === 'create' ? 'New Product' : 'Edit Product'} onClose={() => { setMode(null); setSelected(null); }}>
        <form onSubmit={save} className="grid gap-3">
          <Field label="SKU *"><input name="sku" className="ml-field w-full" required defaultValue={String(selected?.sku ?? '')} /></Field>
          <Field label="Name *"><input name="name" className="ml-field w-full" required defaultValue={String(selected?.name ?? '')} /></Field>
          <Field label="Description"><input name="description" className="ml-field w-full" defaultValue={String(selected?.description ?? '')} /></Field>
          <Field label="Category">
            <select name="categoryUuid" className="ml-field w-full" defaultValue={String(selected?.categoryUuid ?? '')}>
              <option value="">— none —</option>
              {categories.map((c) => <option key={c.uuid} value={c.uuid}>{c.name}</option>)}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Retail Price"><input name="retailPrice" className="ml-field w-full" defaultValue={String(selected?.retailPrice ?? '')} /></Field>
            <Field label="Cost Price"><input name="costPrice" className="ml-field w-full" defaultValue={String(selected?.costPrice ?? '')} /></Field>
          </div>
          <Field label="Reorder Level"><input name="reorderLevel" className="ml-field w-full" defaultValue={String(selected?.reorderLevel ?? '')} /></Field>
          <label className="flex items-center gap-2 text-sm font-semibold"><input name="active" type="checkbox" defaultChecked={selected?.active !== '0' && selected?.active !== 0} /> Active</label>
          {formError && <p className="text-sm text-danger">{formError}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => { setMode(null); setSelected(null); }} className="rounded-md border border-border px-4 py-2 text-sm font-semibold">Cancel</button>
            <button type="submit" disabled={loading} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-accent">{loading ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Modal>
    )}
    {confirm && <ConfirmDialog message="Deactivate this product? It will be hidden from POS but historical data is retained." onConfirm={() => void del(confirm)} onCancel={() => setConfirm(null)} />}
  </>;
}

// ---------------------------------------------------------------------------
// Customers Manager
// ---------------------------------------------------------------------------
function CustomersManager({ accessToken }: { accessToken: string }) {
  const [items, setItems] = useState<Array<Record<string, unknown>>>([]);
  const [selected, setSelected] = useState<Record<string, unknown> | null>(null);
  const [mode, setMode] = useState<'create' | 'edit' | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [formError, setFormError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => { setItems(await shopApi.people.listCustomers(accessToken)); }, [accessToken]);
  useEffect(() => { void load(); }, [load]);

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setFormError(''); setLoading(true);
    const fd = new FormData(e.currentTarget);
    const body = { name: fd.get('name'), code: fd.get('code') || undefined, phone: fd.get('phone') || undefined, email: fd.get('email') || undefined, address: fd.get('address') || undefined, type: fd.get('type') };
    try {
      if (mode === 'create') await shopApi.request('/api/v1/customers', { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      else await shopApi.request(`/api/v1/customers/${selected?.uuid}`, { method: 'PATCH', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      setMode(null); setSelected(null); await load();
    } catch (err) { setFormError(err instanceof Error ? err.message : 'Save failed'); }
    finally { setLoading(false); }
  };

  const deactivate = async (uuid: string) => {
    await shopApi.request(`/api/v1/customers/${uuid}/status`, { method: 'PATCH', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'inactive' }) });
    setConfirm(null); await load();
  };

  return <>
    <ManagerHeader title="Customers" description="Registered customer accounts." count={items.length} onNew={() => { setSelected(null); setMode('create'); }} />
    <div className="ml-card mt-5 overflow-x-auto p-0">
      <table className="ml-table w-full text-left text-sm">
        <thead><tr>{['Code','Name','Phone','Email','Type','Status','Actions'].map((h) => <th key={h} className="px-4 py-3 font-medium text-muted">{h}</th>)}</tr></thead>
        <tbody>
          {items.length === 0 ? <tr><td colSpan={7} className="px-4 py-10 text-center text-muted">No customers yet.</td></tr>
            : items.map((row) => (
              <tr key={String(row.uuid)}>
                <td className="px-4 py-3 font-mono text-xs">{display(row.code)}</td>
                <td className="px-4 py-3 font-medium">{display(row.name)}</td>
                <td className="px-4 py-3">{display(row.phone)}</td>
                <td className="px-4 py-3 text-muted">{display(row.email)}</td>
                <td className="px-4 py-3 capitalize">{display(row.type)}</td>
                <td className="px-4 py-3"><StatusBadge value={row.status} /></td>
                <td className="px-4 py-3">
                  <div className="flex gap-2">
                    <button onClick={() => { setSelected(row); setMode('edit'); }} className="rounded-md border border-border px-2 py-1 text-xs font-semibold hover:bg-surface-muted">Edit</button>
                    <button onClick={() => setConfirm(String(row.uuid))} className="rounded-md border border-danger/30 px-2 py-1 text-xs font-semibold text-danger hover:bg-danger/10">Deactivate</button>
                  </div>
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
    {mode && (
      <Modal title={mode === 'create' ? 'New Customer' : 'Edit Customer'} onClose={() => { setMode(null); setSelected(null); }}>
        <form onSubmit={save} className="grid gap-3">
          <Field label="Name *"><input name="name" className="ml-field w-full" required defaultValue={String(selected?.name ?? '')} /></Field>
          <Field label="Code"><input name="code" className="ml-field w-full" defaultValue={String(selected?.code ?? '')} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Phone"><input name="phone" className="ml-field w-full" defaultValue={String(selected?.phone ?? '')} /></Field>
            <Field label="Email"><input name="email" type="email" className="ml-field w-full" defaultValue={String(selected?.email ?? '')} /></Field>
          </div>
          <Field label="Type">
            <select name="type" className="ml-field w-full" defaultValue={String(selected?.type ?? 'individual')}>
              <option value="individual">Individual</option>
              <option value="business">Business</option>
            </select>
          </Field>
          <Field label="Address"><input name="address" className="ml-field w-full" defaultValue={String(selected?.address ?? '')} /></Field>
          {formError && <p className="text-sm text-danger">{formError}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => { setMode(null); setSelected(null); }} className="rounded-md border border-border px-4 py-2 text-sm font-semibold">Cancel</button>
            <button type="submit" disabled={loading} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-accent">{loading ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Modal>
    )}
    {confirm && <ConfirmDialog message="Deactivate this customer?" onConfirm={() => void deactivate(confirm)} onCancel={() => setConfirm(null)} />}
  </>;
}

// ---------------------------------------------------------------------------
// Suppliers Manager
// ---------------------------------------------------------------------------
function SuppliersManager({ accessToken }: { accessToken: string }) {
  const [items, setItems] = useState<Array<Record<string, unknown>>>([]);
  const [selected, setSelected] = useState<Record<string, unknown> | null>(null);
  const [mode, setMode] = useState<'create' | 'edit' | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [formError, setFormError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => { setItems(await shopApi.people.listSuppliers(accessToken)); }, [accessToken]);
  useEffect(() => { void load(); }, [load]);

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setFormError(''); setLoading(true);
    const fd = new FormData(e.currentTarget);
    const body = { code: fd.get('code'), name: fd.get('name'), contactName: fd.get('contactName') || undefined, contactPhone: fd.get('contactPhone') || undefined, contactEmail: fd.get('contactEmail') || undefined, address: fd.get('address') || undefined, paymentTerms: fd.get('paymentTerms') || undefined };
    try {
      if (mode === 'create') await shopApi.request('/api/v1/suppliers', { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      else await shopApi.request(`/api/v1/suppliers/${selected?.uuid}`, { method: 'PATCH', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      setMode(null); setSelected(null); await load();
    } catch (err) { setFormError(err instanceof Error ? err.message : 'Save failed'); }
    finally { setLoading(false); }
  };

  const del = async (uuid: string) => {
    await shopApi.request(`/api/v1/suppliers/${uuid}`, { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } });
    setConfirm(null); await load();
  };

  return <>
    <ManagerHeader title="Suppliers" description="Product and service suppliers." count={items.length} onNew={() => { setSelected(null); setMode('create'); }} />
    <div className="ml-card mt-5 overflow-x-auto p-0">
      <table className="ml-table w-full text-left text-sm">
        <thead><tr>{['Code','Name','Contact','Phone','Email','Address','Actions'].map((h) => <th key={h} className="px-4 py-3 font-medium text-muted">{h}</th>)}</tr></thead>
        <tbody>
          {items.length === 0 ? <tr><td colSpan={7} className="px-4 py-10 text-center text-muted">No suppliers yet.</td></tr>
            : items.map((row) => (
              <tr key={String(row.uuid)}>
                <td className="px-4 py-3 font-mono text-xs">{display(row.code)}</td>
                <td className="px-4 py-3 font-medium">{display(row.name)}</td>
                <td className="px-4 py-3">{display(row.contactName)}</td>
                <td className="px-4 py-3">{display(row.contactPhone)}</td>
                <td className="px-4 py-3 text-muted">{display(row.contactEmail)}</td>
                <td className="px-4 py-3 text-muted">{display(row.address)}</td>
                <td className="px-4 py-3">
                  <div className="flex gap-2">
                    <button onClick={() => { setSelected(row); setMode('edit'); }} className="rounded-md border border-border px-2 py-1 text-xs font-semibold hover:bg-surface-muted">Edit</button>
                    <button onClick={() => setConfirm(String(row.uuid))} className="rounded-md border border-danger/30 px-2 py-1 text-xs font-semibold text-danger hover:bg-danger/10">Deactivate</button>
                  </div>
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
    {mode && (
      <Modal title={mode === 'create' ? 'New Supplier' : 'Edit Supplier'} onClose={() => { setMode(null); setSelected(null); }}>
        <form onSubmit={save} className="grid gap-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Code *"><input name="code" className="ml-field w-full" required defaultValue={String(selected?.code ?? '')} /></Field>
            <Field label="Name *"><input name="name" className="ml-field w-full" required defaultValue={String(selected?.name ?? '')} /></Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Contact Person"><input name="contactName" className="ml-field w-full" defaultValue={String(selected?.contactName ?? '')} /></Field>
            <Field label="Phone"><input name="contactPhone" className="ml-field w-full" defaultValue={String(selected?.contactPhone ?? '')} /></Field>
          </div>
          <Field label="Email"><input name="contactEmail" type="email" className="ml-field w-full" defaultValue={String(selected?.contactEmail ?? '')} /></Field>
          <Field label="Address"><input name="address" className="ml-field w-full" defaultValue={String(selected?.address ?? '')} /></Field>
          <Field label="Payment Terms"><input name="paymentTerms" className="ml-field w-full" placeholder="e.g. Net 30" defaultValue={String(selected?.paymentTerms ?? '')} /></Field>
          {formError && <p className="text-sm text-danger">{formError}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => { setMode(null); setSelected(null); }} className="rounded-md border border-border px-4 py-2 text-sm font-semibold">Cancel</button>
            <button type="submit" disabled={loading} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-accent">{loading ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Modal>
    )}
    {confirm && <ConfirmDialog message="Deactivate this supplier?" onConfirm={() => void del(confirm)} onCancel={() => setConfirm(null)} />}
  </>;
}

// ---------------------------------------------------------------------------
// Purchases Manager
// ---------------------------------------------------------------------------
function PurchasesManager({ accessToken }: { accessToken: string }) {
  const [items, setItems] = useState<Array<Record<string, unknown>>>([]);
  const [suppliers, setSuppliers] = useState<Array<{ uuid: string; name: string }>>([]);
  const [mode, setMode] = useState<boolean>(false);
  const [formError, setFormError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    const [purchases, sups] = await Promise.all([shopApi.catalog.listPurchases(accessToken), shopApi.people.listSuppliers(accessToken)]);
    setItems(purchases); setSuppliers(sups as Array<{ uuid: string; name: string }>);
  }, [accessToken]);
  useEffect(() => { void load(); }, [load]);

  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setFormError(''); setLoading(true);
    const fd = new FormData(e.currentTarget);
    const body = { supplierUuid: fd.get('supplierUuid'), referenceNumber: fd.get('referenceNumber') || undefined, purchaseDate: fd.get('purchaseDate') || undefined, notes: fd.get('notes') || undefined, items: [] };
    try {
      await shopApi.request('/api/v1/purchases', { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      setMode(false); await load();
    } catch (err) { setFormError(err instanceof Error ? err.message : 'Save failed'); }
    finally { setLoading(false); }
  };

  return <>
    <ManagerHeader title="Purchases" description="Purchase orders from suppliers." count={items.length} onNew={() => setMode(true)} />
    <div className="ml-card mt-5 overflow-x-auto p-0">
      <table className="ml-table w-full text-left text-sm">
        <thead><tr>{['Reference','Supplier','Status','Total Amount','Purchase Date','Created'].map((h) => <th key={h} className="px-4 py-3 font-medium text-muted">{h}</th>)}</tr></thead>
        <tbody>
          {items.length === 0 ? <tr><td colSpan={6} className="px-4 py-10 text-center text-muted">No purchase orders yet.</td></tr>
            : items.map((row, i) => (
              <tr key={String(row.uuid ?? i)}>
                <td className="px-4 py-3 font-mono text-xs">{display(row.referenceNumber)}</td>
                <td className="px-4 py-3 font-medium">{display(row.supplierName)}</td>
                <td className="px-4 py-3"><StatusBadge value={row.status} /></td>
                <td className="px-4 py-3">{display(row.totalAmount)}</td>
                <td className="px-4 py-3">{display(row.purchaseDate)}</td>
                <td className="px-4 py-3 text-muted">{display(row.createdAt)}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
    {mode && (
      <Modal title="New Purchase Order" onClose={() => setMode(false)}>
        <form onSubmit={save} className="grid gap-3">
          <Field label="Supplier *">
            <select name="supplierUuid" className="ml-field w-full" required>
              <option value="">Select supplier…</option>
              {suppliers.map((s) => <option key={s.uuid} value={s.uuid}>{s.name}</option>)}
            </select>
          </Field>
          <Field label="Reference Number"><input name="referenceNumber" className="ml-field w-full" placeholder="e.g. PO-2026-001" /></Field>
          <Field label="Purchase Date"><input name="purchaseDate" type="date" className="ml-field w-full" defaultValue={new Date().toISOString().slice(0, 10)} /></Field>
          <Field label="Notes"><input name="notes" className="ml-field w-full" /></Field>
          <p className="rounded-md border border-border bg-surface-muted px-3 py-2 text-xs text-muted">Add line items after creating the order by going to the purchase details.</p>
          {formError && <p className="text-sm text-danger">{formError}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setMode(false)} className="rounded-md border border-border px-4 py-2 text-sm font-semibold">Cancel</button>
            <button type="submit" disabled={loading} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-accent">{loading ? 'Saving…' : 'Create Order'}</button>
          </div>
        </form>
      </Modal>
    )}
  </>;
}

// ---------------------------------------------------------------------------
// Users Manager (with role management)
// ---------------------------------------------------------------------------
function UsersManager({ accessToken }: { accessToken: string }) {
  const [items, setItems] = useState<Array<Record<string, unknown>>>([]);
  const [roles, setRoles] = useState<Array<{ uuid: string; name: string; description?: string }>>([]);
  const [selected, setSelected] = useState<Record<string, unknown> | null>(null);
  const [mode, setMode] = useState<'create' | 'edit' | 'roles' | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [formError, setFormError] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    const [users, roleList] = await Promise.all([shopApi.admin.listUsers(accessToken), shopApi.admin.listRoles(accessToken)]);
    setItems(users); setRoles(roleList);
  }, [accessToken]);
  useEffect(() => { void load(); }, [load]);

  const saveUser = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setFormError(''); setLoading(true);
    const fd = new FormData(e.currentTarget);
    try {
      if (mode === 'create') {
        await shopApi.request('/api/v1/users', { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: fd.get('username'), displayName: fd.get('displayName'), staffCode: fd.get('staffCode') || undefined, password: fd.get('password'), roleUuid: fd.get('roleUuid') || undefined }) });
      } else {
        await shopApi.request(`/api/v1/users/${selected?.uuid}`, { method: 'PATCH', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ displayName: fd.get('displayName'), staffCode: fd.get('staffCode') || undefined, status: fd.get('status') }) });
      }
      setMode(null); setSelected(null); await load();
    } catch (err) { setFormError(err instanceof Error ? err.message : 'Save failed'); }
    finally { setLoading(false); }
  };

  const assignRole = async (userUuid: string, roleUuid: string) => {
    await shopApi.request(`/api/v1/users/${userUuid}/roles`, { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ roleUuid }) });
    await load();
  };

  const removeRole = async (userUuid: string, roleUuid: string) => {
    await shopApi.request(`/api/v1/users/${userUuid}/roles/${roleUuid}`, { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } });
    await load();
  };

  const deactivate = async (uuid: string) => {
    await shopApi.request(`/api/v1/users/${uuid}`, { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } });
    setConfirm(null); await load();
  };

  const userRoles = (row: Record<string, unknown>): string[] => String(row.roles ?? '').split(',').map((r) => r.trim()).filter(Boolean);
  const userRoleUuids = (row: Record<string, unknown>): string[] => {
    const names = userRoles(row);
    return roles.filter((r) => names.includes(r.name)).map((r) => r.uuid);
  };

  return <>
    <ManagerHeader title="Users & Roles" description="Staff accounts and role assignments." count={items.length} onNew={() => { setSelected(null); setMode('create'); }} />
    <div className="ml-card mt-5 overflow-x-auto p-0">
      <table className="ml-table w-full text-left text-sm">
        <thead><tr>{['Display Name','Username','Staff Code','Roles','Status','Password Change','Actions'].map((h) => <th key={h} className="px-4 py-3 font-medium text-muted">{h}</th>)}</tr></thead>
        <tbody>
          {items.length === 0 ? <tr><td colSpan={7} className="px-4 py-10 text-center text-muted">No users yet.</td></tr>
            : items.map((row) => (
              <tr key={String(row.uuid)}>
                <td className="px-4 py-3 font-medium">{display(row.displayName)}</td>
                <td className="px-4 py-3 font-mono text-xs">{display(row.username)}</td>
                <td className="px-4 py-3 text-muted">{display(row.staffCode)}</td>
                <td className="px-4 py-3">{display(row.roles) || <span className="text-muted italic">No role</span>}</td>
                <td className="px-4 py-3"><StatusBadge value={row.status} /></td>
                <td className="px-4 py-3"><BoolBadge value={row.forcePasswordChange} trueLabel="Required" falseLabel="No" /></td>
                <td className="px-4 py-3">
                  <div className="flex gap-2">
                    <button onClick={() => { setSelected(row); setMode('edit'); }} className="rounded-md border border-border px-2 py-1 text-xs font-semibold hover:bg-surface-muted">Edit</button>
                    <button onClick={() => { setSelected(row); setMode('roles'); }} className="rounded-md border border-border px-2 py-1 text-xs font-semibold hover:bg-surface-muted">Roles</button>
                    <button onClick={() => setConfirm(String(row.uuid))} className="rounded-md border border-danger/30 px-2 py-1 text-xs font-semibold text-danger hover:bg-danger/10">Deactivate</button>
                  </div>
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>

    {(mode === 'create' || mode === 'edit') && (
      <Modal title={mode === 'create' ? 'New User' : `Edit: ${String(selected?.displayName ?? '')}`} onClose={() => { setMode(null); setSelected(null); }}>
        <form onSubmit={saveUser} className="grid gap-3">
          <Field label="Display Name *"><input name="displayName" className="ml-field w-full" required defaultValue={String(selected?.displayName ?? '')} /></Field>
          {mode === 'create' && <Field label="Username *"><input name="username" className="ml-field w-full" required placeholder="lowercase, no spaces" /></Field>}
          <Field label="Staff Code"><input name="staffCode" className="ml-field w-full" defaultValue={String(selected?.staffCode ?? '')} /></Field>
          {mode === 'create' && <Field label="Password *"><input name="password" type="password" className="ml-field w-full" required minLength={8} /></Field>}
          {mode === 'create' && (
            <Field label="Initial Role">
              <select name="roleUuid" className="ml-field w-full">
                <option value="">— none —</option>
                {roles.map((r) => <option key={r.uuid} value={r.uuid}>{r.name}</option>)}
              </select>
            </Field>
          )}
          {mode === 'edit' && (
            <Field label="Status">
              <select name="status" className="ml-field w-full" defaultValue={String(selected?.status ?? 'active')}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="suspended">Suspended</option>
              </select>
            </Field>
          )}
          {formError && <p className="text-sm text-danger">{formError}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => { setMode(null); setSelected(null); }} className="rounded-md border border-border px-4 py-2 text-sm font-semibold">Cancel</button>
            <button type="submit" disabled={loading} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-accent">{loading ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Modal>
    )}

    {mode === 'roles' && selected && (
      <Modal title={`Roles: ${String(selected.displayName ?? '')}`} onClose={() => { setMode(null); setSelected(null); }}>
        <div className="grid gap-3">
          <p className="text-sm text-muted">Current roles assigned to this user. Roles determine what permissions they have.</p>
          <div className="grid gap-2">
            {roles.map((role) => {
              const assigned = userRoleUuids(selected).includes(role.uuid);
              return (
                <div key={role.uuid} className="flex items-center justify-between rounded-md border border-border px-3 py-2">
                  <div>
                    <p className="text-sm font-semibold">{role.name}</p>
                    {role.description && <p className="text-xs text-muted">{role.description}</p>}
                  </div>
                  {assigned
                    ? <button onClick={() => void removeRole(String(selected.uuid), role.uuid)} className="rounded-md border border-danger/30 px-3 py-1 text-xs font-semibold text-danger hover:bg-danger/10">Remove</button>
                    : <button onClick={() => void assignRole(String(selected.uuid), role.uuid)} className="rounded-md border border-border px-3 py-1 text-xs font-semibold text-primary hover:bg-surface-muted">Assign</button>
                  }
                </div>
              );
            })}
          </div>
          <div className="flex justify-end pt-2">
            <button onClick={() => { setMode(null); setSelected(null); void load(); }} className="rounded-md border border-border px-4 py-2 text-sm font-semibold">Done</button>
          </div>
        </div>
      </Modal>
    )}

    {confirm && <ConfirmDialog message="Deactivate this user? They will no longer be able to log in." onConfirm={() => void deactivate(confirm)} onCancel={() => setConfirm(null)} />}
  </>;
}

// ---------------------------------------------------------------------------
// Legacy UsersView (kept for backward compatibility)
// ---------------------------------------------------------------------------
function UsersView({ rows }: { rows: Array<Record<string, unknown>> }) {
  return <ListView title="Users" description="Staff accounts." columns={['displayName','username','staffCode','roles','status','forcePasswordChange']} rows={rows} />;
}


function createShopApi() {
  // Always use HTTP — the Vite proxy forwards /api/* to Fastify in Electron,
  // and the preload IPC API doesn't expose the new catalog/admin/people methods.

  const configuredApiBaseUrl = (import.meta.env.VITE_SHOP_LOCAL_API_BASE_URL as string | undefined)?.trim().replace(/\/$/, '');
  const apiBaseUrl = configuredApiBaseUrl ?? '';

  // Session state held inside the closure so the request helper can auto-refresh
  let _accessToken = '';
  let _refreshToken = '';
  let _onExpired: (() => void) | null = null;

  const rawRequest = async <T,>(path: string, init?: RequestInit): Promise<T> => {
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

  // request wrapper that auto-refreshes an expired access token once before failing
  const request = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    try {
      return await rawRequest<T>(path, init);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      // Try refresh only for auth errors, when we have a refresh token, and not for auth endpoints
      if ((msg.includes('workstation session') || msg.includes('401')) && _refreshToken && !path.includes('/auth/')) {
        try {
          const refreshed = await rawRequest<{ accessToken: string; refreshToken?: string }>('/api/v1/auth/refresh', {
            method: 'POST',
            body: JSON.stringify({ refreshToken: _refreshToken }),
          });
          _accessToken = refreshed.accessToken;
          if (refreshed.refreshToken) _refreshToken = refreshed.refreshToken;
          // Rebuild the request headers with the new token and retry once
          const newInit = {
            ...init,
            headers: {
              ...(init?.headers ?? {}),
              Authorization: `Bearer ${_accessToken}`,
            },
          };
          return await rawRequest<T>(path, newInit);
        } catch {
          // Refresh itself failed — session is truly expired
          _accessToken = '';
          _refreshToken = '';
          _onExpired?.();
          throw err;
        }
      }
      throw err;
    }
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
      login: (username: string, password: string) => request<{ authenticated: boolean; accessToken?: string; refreshToken?: string }>('/api/v1/auth/login', {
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
      status: (accessToken: string) => request<Record<string, unknown>>('/api/v1/system/status', { headers: withAuth(accessToken) }),
      retry: (accessToken: string, queueUuid?: string) => request<void>('/api/v1/sync/retry', { method: 'POST', headers: withAuth(accessToken), body: JSON.stringify({ queueUuid }) }),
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
    catalog: {
      listProducts: (accessToken: string, search?: string) =>
        request<Array<Record<string, unknown>>>(`/api/v1/products${query({ search })}`, { headers: withAuth(accessToken) }),
      listInventory: (accessToken: string) =>
        request<Array<Record<string, unknown>>>('/api/v1/inventory/stocks/detailed', { headers: withAuth(accessToken) }),
      listPurchases: (accessToken: string) =>
        request<Array<Record<string, unknown>>>('/api/v1/purchases', { headers: withAuth(accessToken) }),
    },
    people: {
      listCustomers: (accessToken: string) =>
        request<Array<Record<string, unknown>>>('/api/v1/customers', { headers: withAuth(accessToken) }),
      listSuppliers: (accessToken: string) =>
        request<Array<Record<string, unknown>>>('/api/v1/suppliers', { headers: withAuth(accessToken) }),
    },
    operations: {
      listExpenses: (accessToken: string, date?: string) =>
        request<Array<Record<string, unknown>>>(`/api/v1/expenses${query({ from: date, to: date })}`, { headers: withAuth(accessToken) }),
      searchSales: (accessToken: string, date?: string) =>
        request<Array<Record<string, unknown>>>(`/api/v1/pos/sales/search${query({ from: date, to: date })}`, { headers: withAuth(accessToken) }),
      listCashierShifts: (accessToken: string) =>
        request<Array<Record<string, unknown>>>('/api/v1/cashier-shifts/history', { headers: withAuth(accessToken) }),
    },
    admin: {
      listUsers: (accessToken: string) =>
        request<Array<Record<string, unknown>>>('/api/v1/users', { headers: withAuth(accessToken) }),
      listRoles: (accessToken: string) =>
        request<Array<{ uuid: string; name: string; description?: string }>>('/api/v1/roles', { headers: withAuth(accessToken) }),
    },
    // Expose the raw request helper for CRUD mutations inside manager components
    request: request as <T = unknown>(path: string, init?: RequestInit) => Promise<T>,
    // Called after login to register tokens for auto-refresh
    setSession(accessToken: string, refreshTokenValue: string, onExpired: () => void) {
      _accessToken = accessToken;
      _refreshToken = refreshTokenValue;
      _onExpired = onExpired;
    },
    clearSession() {
      _accessToken = '';
      _refreshToken = '';
      _onExpired = null;
    },
  };
}
