import { compileSchema } from './schema.mjs';
import { error, fail, safeError } from './errors.mjs';
const adapterOwners = new WeakMap();
const connectionTokens = new WeakMap();
const defaults = {maxOwnedBytes:8192,maxValueBytes:4096,maxItems:1000,maxKeys:128};
const bytes = value => new TextEncoder().encode(value).length;
const parts = href => new URL(href,'http://viewstem.invalid').search.slice(1).split('&').filter(Boolean).map(raw=>{
  const [key,value]=[...new URLSearchParams(raw)][0]??['',''];
  return {raw,key,value,encodedValue:raw.includes('=')?raw.slice(raw.indexOf('=')+1):''};
});
export function mergeOwnedUrl(href,patch) {
  const url=new URL(href,'http://viewstem.invalid'),changes=new Map(Object.entries(patch)),existing=parts(href);
  for(const [key,value] of changes){const found=existing.filter(p=>p.key===key);if(value===null?found.length===0:found.length===1&&found[0].value===value)changes.delete(key);}
  const retained=existing.filter(p=>!changes.has(p.key)).map(p=>p.raw);
  for(const [key,value] of changes)if(value!==null)retained.push(new URLSearchParams([[key,value]]).toString());
  url.search=retained.join('&');return url.href;
}
function profile(plan) {
  const types=plan.types.filter(kind=>kind!=='null');
  if(types.length!==1)fail('INVALID_DEFINITION');
  const kind=types[0];
  if(['string','number','boolean'].includes(kind))return kind;
  if(!['array','set'].includes(kind))fail('INVALID_DEFINITION');
  const child=kind==='array'?plan.items:plan.setItems;
  if(!child || child.types.length!==1 || !['string','number'].includes(child.types[0]) || plan.prefix.length)fail('INVALID_DEFINITION');
  return kind;
}
function prepareStateUrl(store, { adapter, bindings, limits: custom = {} }) {
  if (!adapter || !Array.isArray(bindings)) fail('INVALID_DEFINITION');
  const { read, subscribe, writeOwned } = adapter;
  if ([read, subscribe, writeOwned].some(method => typeof method !== 'function')) fail('INVALID_DEFINITION');
  const io = {
    read: () => Reflect.apply(read, adapter, []),
    subscribe: listener => Reflect.apply(subscribe, adapter, [listener]),
    writeOwned: (patch, options) => Reflect.apply(writeOwned, adapter, [patch, options]),
  };
  const limits={...defaults,...custom};
  for(const [key,value] of Object.entries(limits))if(!(key in defaults)||!Number.isSafeInteger(value)||value<1)fail('INVALID_DEFINITION');
  if(bindings.length>limits.maxKeys)fail('LIMIT_EXCEEDED');
  const keys=new Set(),targets=new Set();
  const prepared=bindings.map(({ target, key: configuredKey, history: configuredHistory })=>{
    const contract=store.contract(target);if(!contract.writable)fail('TYPE_MISMATCH');
    const key=configuredKey??`p.${target.address.name}`,address=JSON.stringify(target.address);
    if(typeof key!=='string'||keys.has(key)||targets.has(address))fail('INVALID_DEFINITION');keys.add(key);targets.add(address);
    const history = configuredHistory ?? 'replace';
    if(!['push','replace'].includes(history))fail('INVALID_DEFINITION');
    const validator=compileSchema(contract.schema),kind=profile(validator.plan);
    return {target,key,history,kind,validator};
  });
  return { adapter, io, prepared, keys, limits };
}
export function prepareUrlConnection(store, options, { previous = null, isOpen = () => true, viewOwned = false } = {}) {
  store.beginMutation();
  if (!viewOwned && store.urlConnection) fail('INVALID_DEFINITION');
  let previousKeys = connectionTokens.get(previous);
  if (!options && !previousKeys) fail('INVALID_DEFINITION');
  const { adapter, io, prepared = [], keys = new Set(), limits } = options ? prepareStateUrl(store, options) : {};
  // Only validated bindings can identify a single target before admission.
  const beginUrlMutation = bindings => store.beginMutation(bindings.length === 1 ? bindings[0].target.address : undefined);
  const { restore = true, onError } = options ?? {};
  const token = {};
  let claims;
  const reserved = new Map();
  const controller = new AbortController();
  const { signal } = controller;
  let readyResolve, readyReject;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  // View-owned and fire-and-forget connections can observe failures via diagnostics.
  ready.catch(() => {});
  let alive = true, paused = false, started = false, activating = false, initialized = false, readyState = false;
  let revision = 0, cleanupRevision, restoring = false, firstRestore = true, restorePending = restore;
  let starting = false, startupDenial;
  const lastDenial = new Map();
  const open = () => alive && store.urlConnection === connection && isOpen();
  const check = () => { if (!open()) fail('CANCELLED'); };
  const initialPending = new Set();
  const bindingByGeneration = new Map(prepared.map(binding => [binding.target.generation, binding]));
  const dirty = new Map(), diagnostics = [];
  const diagnostic = (caught, kind, key) => {
    const failure = safeError(caught, 'TYPE_MISMATCH');
    return error(failure.code, { ...failure, kind, ...(key === undefined ? {} : { key }) });
  };
  const emit = item => {
    if (!isOpen()) return;
    diagnostics.push(item);
    try { onError?.(item); } catch {}
  };
  const report = (caught, kind, key) => emit(diagnostic(caught, kind, key));
  const reportDenial = (caught, kind) => {
    // One error per drain. Mark each operation before onError can retry it.
    if (lastDenial.get(kind) === caught) return;
    lastDenial.set(kind, caught);
    report(caught, kind);
  };
  const limitOutput=patch=>{
    const owned=parts(mergeOwnedUrl(io.read(),patch)).filter(part=>keys.has(part.key));
    if(bytes(owned.map(part=>part.raw).join('&'))>limits.maxOwnedBytes || owned.some(part=>bytes(part.encodedValue)>limits.maxValueBytes))fail('LIMIT_EXCEEDED');
  };
  const writeDirty=()=>{
    if(!open()||paused||!started||activating||!readyState||restoring||cleanupRevision===revision||!dirty.size)return;
    const current=++revision,isCurrent=()=>open()&&!paused&&revision===current;
    const patch=Object.fromEntries([...dirty].map(([key,item])=>[key,item.value]));
    const mode=[...dirty.values()].some(item=>item.history==='push')?'push':'replace';
    try{
      if([...dirty.values()].some(item=>item.count>limits.maxItems))fail('LIMIT_EXCEEDED');limitOutput(patch);
      if (!isCurrent()) return;
      Promise.resolve(io.writeOwned(patch,{mode,isCurrent})).then(result=>{if(isCurrent()&&result?.applied!==false)dirty.clear();},caught=>{if(isCurrent())report(caught,'write');});
    }catch(caught){if(isCurrent())report(caught,'write');}
  };
  const applyRestore = onDeferredFailure => {
    const restoringRevision = revision;
    const isCurrent = () => open() && !paused && revision === restoringRevision;
    let synchronous = true;
    const wasRestoring = restoring;
    restoring = true;
    try {
      store.restore(() => {
        const wasRestoring = restoring;
        restoring = true;
        try { return restoreEntries(isCurrent); }
        finally { restoring = wasRestoring; }
      }, isCurrent, () => {
        firstRestore = false;
        readyState = true;
        readyResolve();
        if (!synchronous) {
          // Let subscriber writes drain before retrying any remaining dirty keys.
          const restoredRevision = revision;
          queueMicrotask(() => { if (revision === restoredRevision) writeDirty(); });
        }
      }, caught => {
        if (synchronous) throw caught;
        onDeferredFailure(caught);
      });
    } finally {
      restoring = wasRestoring;
      synchronous = false;
    }
    writeDirty();
  };
  const restoreEntries = isCurrent => {
    const all=parts(io.read()),owned=all.filter(part=>keys.has(part.key));
    check();
    if (!isCurrent()) return [];
    const tooLarge=bytes(owned.map(part=>part.raw).join('&'))>limits.maxOwnedBytes;
    return prepared.map(binding=>{
      if (dirty.has(binding.key) || (firstRestore && initialPending.has(binding.target) && store.hasWritten(binding.target))) {
        return [binding.target, binding.target.getSnapshot()];
      }
      const found=owned.filter(part=>part.key===binding.key);let snapshot=binding.baseline;
      if(snapshot.status==='pending')snapshot={status:'missing'};
      if(found.length)try{
        if(tooLarge||found.some(part=>bytes(part.encodedValue)>limits.maxValueBytes))fail('LIMIT_EXCEEDED');
        if(found.length!==1)fail('TYPE_MISMATCH');
        let value=JSON.parse(found[0].value);
        if(Array.isArray(value)&&value.length>limits.maxItems)fail('LIMIT_EXCEEDED');
        if(binding.kind==='set'&&Array.isArray(value))value=new Set(value);
        snapshot={status:'ready',value:binding.validator.accept(value)};
      }catch(caught){report(caught,'restore',binding.key);}
      return [binding.target,snapshot];
    });
  };
  const initialize=(checked = false)=>{
    if(!open()||paused||!started||initialized)return;
    for(const binding of prepared)binding.baseline=store.baseline(binding.target);
    if(!prepared.every(binding=>binding.baseline.status!=='pending'))return;
    if (restorePending && !checked) beginUrlMutation(prepared);
    initialized=true;
    if (restorePending) applyRestore(failConnect);
    else {
      firstRestore = false;
      readyState = true;
      readyResolve();
      writeDirty();
    }
  };
  const failConnect = caught => {
    if (!open()) return;
    if (starting && store.isDrainDenial(caught)) startupDenial ??= caught;
    const failure = diagnostic(caught, 'connect');
    close(failure);
    if (!startupDenial) emit(failure);
  };
  const guardedInitialize = (checked = false) => {
    try { initialize(checked); }
    catch (caught) { failConnect(caught); }
  };
  const guardedRestore = (checked = false) => {
    const onFailure = caught => {
      if (store.isDrainDenial(caught) || !readyState) failConnect(caught);
      else if (open()) report(caught, 'restore');
    };
    try {
      if (!checked) beginUrlMutation(prepared);
      applyRestore(onFailure);
    }
    catch (caught) { onFailure(caught); }
  };
  const restoreNow=(external = false)=>{
    if(!open()||paused||!started)return;
    try { beginUrlMutation(prepared); }
    catch (caught) {
      if (!store.isDrainDenial(caught)) throw caught;
      if (external || !readyState) failConnect(caught);
      else reportDenial(caught, 'restore');
      return;
    }
    ++revision;dirty.clear();restorePending=true;
    if(!initialized)guardedInitialize(true);
    else guardedRestore(true);
  };
  const observeStore=payload=>{
    if (!open() || paused) return;
    let changed = false;
    for (const { target, generation } of payload.changes) {
      const binding = bindingByGeneration.get(generation);
      if (!binding) continue;
      // The first URL restore still takes precedence for ready baselines during startup.
      if (!started && restore && !initialPending.has(binding.target)) continue;
      const snapshot = payload.states[JSON.stringify([target.scopeId, target.name])];
      if (!snapshot || snapshot.status === 'pending') continue;
      const value = snapshot.status === 'ready' ? snapshot.value : undefined;
      const data = value instanceof Set ? [...value] : value;
      dirty.set(binding.key, {
        value: data === undefined ? null : JSON.stringify(data),
        count: Array.isArray(data) ? data.length : 0,
        history: binding.history,
      });
      changed = true;
    }
    if (changed) {
      if (!restoring && (readyState || cleanupRevision === revision)) {
        ++revision;
        if (initialized && !readyState) guardedRestore();
      }
      writeDirty();
    }
  };
  let stopUrl, stopBaseline, stopStore;
  const stopAdapter = stop => {
    try { stop?.(); } catch (caught) { report(caught, 'cleanup'); }
  };
  const close = failure => {
    if (!alive) return;
    alive = false;
    ++revision;
    dirty.clear();
    stopStore?.();
    stopBaseline?.();
    for (const [owned, ownedKeys] of reserved) {
      for (const key of ownedKeys) if (owned.get(key) === token) owned.delete(key);
    }
    store.releaseUrl(connection);
    controller.abort();
    if (failure) readyReject(failure); else readyResolve();
    stopAdapter(stopUrl);
  };
  const dispose = () => close();
  const connection=Object.freeze({ready,isReady:()=>open()&&!paused&&readyState,restore:()=>restoreNow(),getDiagnostics:()=>[...diagnostics], dispose,
    validateReservation() {
      const pending = prepared.filter(binding => store.baseline(binding.target).status === 'pending');
      store.validateUrlReservation(previous);
      const nextClaims = adapter ? adapterOwners.get(adapter) ?? new Map() : undefined;
      const old = previousKeys;
      if (nextClaims) for (const key of keys) {
        const owner = nextClaims.get(key);
        if (owner && (nextClaims !== old?.claims || owner !== old.token || !old.keys.has(key))) fail('INVALID_DEFINITION');
      }
      return { pending, claims: nextClaims, old, addresses: prepared.map(binding => binding.target.address) };
    },
    installReservation(reservation) {
      const { pending, old, addresses } = reservation;
      for (const binding of pending) initialPending.add(binding.target);
      claims = reservation.claims;
      store.reserveUrl(connection);
      if (old) reserved.set(old.claims, new Set(old.keys));
      if (claims) {
        adapterOwners.set(adapter, claims);
        reserved.set(claims, new Set([...(reserved.get(claims) ?? []), ...keys]));
      }
      for (const [owned, ownedKeys] of reserved) for (const key of ownedKeys) owned.set(key, token);
      previous?.pause();
      previous = null;
      if (io) stopStore = store.observeUrlChanges(addresses, observeStore);
      connectionTokens.set(connection, { token, keys, claims, io });
    },
    start() {
      if (!open()) return false;
      if (!io) { dispose(); return true; }
      starting = true;
      activating = true;
      try {
        let initialNotifications = 0;
        const stop = io.subscribe(() => {
          if (started) restoreNow(true);
          else if (!viewOwned && open()) initialNotifications++;
        });
        if (typeof stop !== 'function') fail('INVALID_DEFINITION');
        if (!open()) { stopAdapter(stop); fail('CANCELLED'); }
        stopUrl = stop;
        stopBaseline = store.observeBaseline(() => guardedInitialize());
        started = true;
        initialize(true);
        while (initialNotifications-- > 0 && open()) restoreNow(true);
        check();
        activating = false;
        writeDirty();
        // A synchronous navigation during writeOwned can close this connection
        // inside a nested drain. Report the failure, not View cancellation.
        if (startupDenial) throw startupDenial;
        return open();
      } catch (caught) {
        const denial = startupDenial ?? (store.isDrainDenial(caught) ? caught : undefined);
        const cancelled = !open();
        dispose();
        if (denial) throw denial;
        if (cancelled) return false;
        throw caught;
      } finally { activating = false; starting = false; }
    },
    pause() { paused = true; },
    async cleanupPrevious(timeout, clock) {
      const old = previousKeys;
      previousKeys = undefined;
      if (!old) return;
      const failure = await new Promise(resolve => {
        let active = true, timer;
        const set = clock ? clock.setTimeout.bind(clock) : setTimeout;
        const clear = clock ? clock.clearTimeout.bind(clock) : clearTimeout;
        const now = () => clock ? (typeof clock.now === 'function' ? clock.now() : clock.now) : Date.now();
        let deadline;
        const isCurrent = () => active && !signal.aborted && open() && [...old.keys].every(key => old.claims.get(key) === token);
        const clearTimer = handle => { if (handle !== undefined) try { clear(handle); } catch {} };
        const finish = failure => {
          if (!active) return;
          active = false;
          clearTimer(timer);
          signal.removeEventListener('abort', cancel);
          resolve(failure);
        };
        const cancel = () => finish();
        const arm = () => {
          try {
            if (!isCurrent()) { cancel(); return; }
            const remaining = deadline - now();
            if (!isCurrent()) { cancel(); return; }
            if (remaining <= 0) finish(error('TIMEOUT'));
            else {
              const handle = set(arm, Math.min(remaining, 2_147_483_647));
              if (!isCurrent()) { clearTimer(handle); cancel(); }
              else timer = handle;
            }
          } catch (cause) { finish(safeError(cause)); }
        };
        if (!isCurrent()) { cancel(); return; }
        signal.addEventListener('abort', cancel, { once: true });
        try {
          deadline = now() + timeout;
          arm();
          if (!isCurrent()) { cancel(); return; }
          const patch = Object.fromEntries([...old.keys].map(key => [key, null]));
          Promise.resolve(old.io.writeOwned(patch, { mode: 'replace', isCurrent })).then(
            result => finish(result?.applied === false ? error('INTERNAL_ERROR') : undefined),
            caught => finish(safeError(caught)),
          );
        } catch (caught) { finish(safeError(caught)); }
      });
      for (const key of old.keys) {
        if (old.claims === claims && keys.has(key)) continue;
        if (old.claims.get(key) === token) old.claims.delete(key);
      }
      if (old.claims === claims) reserved.set(claims, keys);
      else reserved.delete(old.claims);
      return failure;
    },
    async removeOwned(selected = prepared.map(binding => binding.target)) {
      if (!open() || paused) return { applied: false };
      const matched = prepared.filter(binding => selected.includes(binding.target));
      if (!matched.length) return { applied: true };
      try { beginUrlMutation(matched); }
      catch (caught) {
        if (!store.isDrainDenial(caught)) throw caught;
        reportDenial(caught, 'replace-cleanup');
        return { applied: false };
      }
      const current = ++revision;
      cleanupRevision = current;
      const isCurrent = () => open() && !paused && revision === current;
      for (const { key } of matched) dirty.delete(key);
      try {
        return await io.writeOwned(Object.fromEntries(matched.map(({ key }) => [key, null])), { mode: 'replace', isCurrent });
      } catch (caught) {
        if (isCurrent()) {
          if (store.isDrainDenial(caught)) reportDenial(caught, 'replace-cleanup');
          else report(caught, 'replace-cleanup');
        }
        return { applied: false };
      } finally {
        if (cleanupRevision === current) cleanupRevision = undefined;
        if (isCurrent()) {
          if (initialized && !readyState) guardedRestore();
          else writeDirty();
        }
      }
    },
  });
  return connection;
}
