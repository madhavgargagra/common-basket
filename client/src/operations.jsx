import React, { useEffect, useId, useRef, useState } from 'react'
import { Link, NavLink, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { dateTime, label, money } from './api'
import { useResource, useSession } from './session'
import { Dropdown, FormDropdown } from './dropdown'
import { clockTime, useRemainingSeconds } from './countdown'

const sections = {
  ADMIN: [['overview', 'Overview'], ['catalogue', 'Catalogue'], ['network', 'Warehouses & staff'], ['stock', 'Stock'], ['batches', 'Batches'], ['trips', 'Trips'], ['exceptions', 'Exceptions'], ['payments', 'Pending payments'], ['disputes', 'Disputes'], ['settings', 'Delivery settings'], ['audit', 'Audit log']],
  WAREHOUSE_MANAGER: [['stock', 'Stock'], ['batches', 'Batches']],
  DELIVERY: [['trips', 'Assigned trips']]
}

const adminGroups = [
  ['Overview', ['overview']],
  ['Inventory and fulfilment', ['stock', 'batches', 'trips', 'exceptions']],
  ['Catalogue and accounts', ['catalogue', 'network']],
  ['Support and settings', ['payments', 'disputes', 'settings', 'audit']]
]

const batchStatuses = ['OPEN', 'LOCKED', 'PREPARING', 'READY_FOR_TRIP', 'ASSIGNED_TO_TRIP', 'DISPATCHED', 'COMPLETED']
const recordId = record => record.id ?? record._id
const options = records => records.map(record => [recordId(record), record.name])
const choices = values => values.map(value => [value, label(value)])
const paise = value => Math.round(Number(value) * 100)
const field = (name, title, props = {}) => ({ name, title, props })
const number = (name, title, props) => field(name, title, { type: 'number', ...props })
const select = (name, title, values, props) => ({ name, title, options: values, props })

function Action({ title, path, method = 'POST', fields = [], payload = value => value, run, done, confirm, confirmLabel, keepValues = false, changedOnly = false, disabled = false, secondary = false }) {
  const { api } = useSession()
  const feedbackId = useId()
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const [fieldErrors, setFieldErrors] = useState({})
  const [confirming, setConfirming] = useState(false)
  const ready = fields.every(input => !input.options || input.options.length || input.props?.required === false)
  return <form className={fields.length ? 'stack ops-form' : 'ops-action'} onChange={event => {
    setConfirming(false)
    const name = event.target.name
    if (fieldErrors[name]) setFieldErrors(previous => ({ ...previous, [name]: undefined }))
  }} onSubmit={async event => {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const data = new FormData(form)
    const missingChoice = fields.find(input => input.options && input.props?.required !== false && !data.get(input.name))
    if (missingChoice) {
      setFeedback({ message: `Select ${missingChoice.title.toLowerCase()}.`, error: true })
      form.querySelector(`[data-dropdown-name="${missingChoice.name}"]`)?.focus()
      return
    }
    if (confirm && (!confirming || !event.nativeEvent.submitter)) {
      setFeedback(null)
      setConfirming(true)
      return
    }
    setConfirming(false)
    setFeedback(null)
    setFieldErrors({})
    setBusy(true)
    try {
      let body = fields.length ? payload(Object.fromEntries(data), data) : payload(undefined)
      if (changedOnly) {
        const original = payload(Object.fromEntries(fields.map(input => [input.name, String(input.props?.defaultValue ?? '')])))
        body = Object.fromEntries(Object.entries(body).filter(([name, value]) => JSON.stringify(value) !== JSON.stringify(original[name])))
        if (!Object.keys(body).length) {
          setFeedback({ message: 'No changes to save.' })
          return
        }
      }
      const result = run ? await run(api, body) : await api(path, { method, body })
      const message = done?.(result)
      if (!keepValues) form.reset()
      for (const input of fields) {
        if (input.clearAfterSave) form.elements.namedItem(input.name).value = ''
      }
      setFeedback({ message: typeof message === 'string' ? message : 'Saved.' })
    } catch (error) {
      const inline = (error.fields ?? []).filter(issue => fields.some(input => !input.options && input.name === issue.path))
      if (inline.length) {
        setFieldErrors(Object.fromEntries(inline.map(issue => [issue.path, issue.message])))
        form.elements.namedItem(inline[0].path)?.focus()
      }
      if (!inline.length || inline.length !== error.fields.length) setFeedback({ message: error.message, error: true })
    } finally { setBusy(false) }
  }}>
    {fields.length > 0 && <div className="ops-fields">{fields.map(input => input.options ?
      <FormDropdown key={input.name} name={input.name} label={input.title} options={input.options}
        placeholder={`Select ${input.title.toLowerCase()}`} {...input.props}
        onChange={value => { setConfirming(false); input.props?.onChange?.(value) }} /> :
      <div className="ops-field" key={input.name}>
        <ActionField input={input} message={fieldErrors[input.name]} errorId={feedbackId + input.name}
          onInvalid={input.name === 'code' ? event => {
            event.preventDefault()
            setFieldErrors({ code: 'Enter the six-digit pickup code.' })
            event.currentTarget.focus()
          } : undefined} />
      </div>)}</div>}
    <div className="ops-confirm">
      {confirming && <p role="status" className="notice">{confirm}</p>}
      <div className="ops-inline-actions">
        <button type="submit" className={`button ${secondary && !confirming ? 'button-outline' : 'button-dark'}`} disabled={busy || !ready || disabled}>{busy ? 'Saving…' : confirming ? (confirmLabel ?? `Confirm ${title.toLowerCase()}`) : title}</button>
        {confirming && <button type="button" className="button button-outline" onClick={() => setConfirming(false)}>Cancel</button>}
      </div>
    </div>
    {feedback && <p className={feedback.error ? 'error' : 'muted'} role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
  </form>
}

function ActionField({ input, message, errorId, onInvalid }) {
  const Control = input.multiline ? 'textarea' : 'input'
  return <>
    <label>{input.title}<Control name={input.name} required {...input.props} onInvalid={onInvalid}
      aria-invalid={message ? true : undefined} aria-describedby={message
        ? [input.props?.['aria-describedby'], errorId].filter(Boolean).join(' ')
        : input.props?.['aria-describedby']} /></label>
    {message && <p id={errorId} className="field-error" role="alert">{message}</p>}
  </>
}

function BulkListAction({ title, listPath, nested, eligible, apply, done, confirm, fields, disabled }) {
  return <Action title={title} fields={fields} disabled={disabled} confirm={confirm} confirmLabel="Apply to all" run={async (api, body) => {
    const ids = new Set()
    let page = 1
    let result
    // Gather IDs before updates can move records between pages.
    do {
      const separator = listPath.includes('?') ? '&' : '?'
      const data = await api(`${listPath}${separator}page=${page}&limit=100`)
      result = nested ? data[nested] : data
      for (const item of result.items) if (eligible(item)) ids.add(recordId(item))
    } while (page++ * result.limit < result.total)

    let updated = 0
    let failure
    for (const id of ids) {
      try {
        if (await apply(api, id, body) !== false) updated++
      } catch (error) {
        failure ??= error
      }
    }
    return { updated, total: ids.size, failure }
  }} done={({ updated, total, failure }) => {
    done()
    if (failure) return `Updated ${updated} of ${total}. ${failure.message}`
    return updated ? `Updated ${updated} ${updated === 1 ? 'record' : 'records'}.` : 'No eligible records to update.'
  }} />
}

const confirmStockReturn = (api, id) => api(`/orders/${id}/receive-return`, { method: 'POST' })

function EditRecord({ title, path, item, summary, fields, payload, done, children, allowVisibility = true }) {
  return <details className="ops-edit">
    <summary>{item.name} · {item.active ? 'Active' : 'Inactive'}{summary && <small>{summary}</small>}</summary>
    <Action title={title} path={`${path}/${recordId(item)}`} method="PATCH" fields={fields} payload={payload} done={done} keepValues changedOnly />
    {children}
    {allowVisibility && <Visibility item={item} path={path} done={done} />}
  </details>
}

function List({ resource, empty = 'No records yet.', children }) {
  if (resource.loading) return <p role="status">Loading…</p>
  return <>
    {resource.error && <div className="queue-refresh-error" role="alert">
      <p>{resource.data ? 'Could not refresh this list. The last loaded records are shown below.' : resource.error}</p>
      <button type="button" className="button button-outline" onClick={resource.reload}>Retry</button>
    </div>}
    {resource.data?.items.length ? <ul className="item-list ops-list">{resource.data.items.map(item => <li key={recordId(item)}>{children(item)}</li>)}</ul>
      : !resource.error && <p className="muted">{empty}</p>}
  </>
}

function useList(path) {
  const [page, setPage] = useState(1)
  const resource = useResource(path + (path.includes('?') ? '&' : '?') + `page=${page}`, { keepDataOnError: true })
  useEffect(() => {
    if (resource.data) setPage(current => Math.min(current, Math.max(1, Math.ceil(resource.data.total / resource.data.limit))))
  }, [resource.data])
  return { ...resource, page, setPage }
}

function Pager({ resource }) {
  if (!resource.data || resource.data.total <= resource.data.limit) return null
  const last = Math.ceil(resource.data.total / resource.data.limit)
  return <nav className="pagination" aria-label="List pages">
    <button className="button button-outline" disabled={resource.page === 1} onClick={() => resource.setPage(resource.page - 1)}>Previous</button>
    <span>Page {resource.page} of {last}</span>
    <button className="button button-outline" disabled={resource.page >= last} onClick={() => resource.setPage(resource.page + 1)}>Next</button>
  </nav>
}

function Panel({ title, children }) {
  return <section className="panel ops-panel"><h2>{title}</h2>{children}</section>
}

function AddRecord({ title, children }) {
  return <details className="ops-create"><summary>{title}</summary>{children}</details>
}

function QueueSearch({ label, search, apply, maxLength = 80 }) {
  const [draft, setDraft] = useState(search)
  return <form className="queue-search" onSubmit={event => { event.preventDefault(); apply(draft.trim()) }}>
    <label>{label}<input type="search" value={draft} maxLength={maxLength} enterKeyHint="search" onChange={event => setDraft(event.target.value)} /></label>
    <div className="ops-inline-actions"><button className="button button-outline">Search</button>
      {search && <button type="button" className="button button-outline" onClick={() => { setDraft(''); apply('') }}>Clear</button>}</div>
  </form>
}

function QueueRecord({ title, status, positive, children }) {
  return <span className="queue-record">
    <span className="queue-record-heading"><strong>{title}</strong>
      <span className={`status-pill ${positive ? 'status-paid' : ''}`}>{status}</span>
    </span>
    {children}
  </span>
}

function Overview() {
  const stats = useResource('/admin/dashboard')
  return <div className="ops-overview">
    <section aria-labelledby="operations-status">
      <h2 id="operations-status">Current workload</h2>
      {stats.loading && <p role="status">Loading overview…</p>}
      {stats.error && <div className="panel" role="alert"><p>{stats.error}</p><button type="button" className="button button-outline" onClick={stats.reload}>Try again</button></div>}
      {stats.data && <div className="ops-metrics">{[
        ['openBatches', 'Open batches', 'batches?status=OPEN'], ['pendingOrders', 'Pending payments', 'payments'],
        ['activeTrips', 'Active trips', 'trips?stage=active'], ['unresolvedDisputes', 'Open disputes', 'disputes?stage=open']
      ].map(([key, title, section]) => <Link className="panel ops-metric-link" to={`/operations/${section}`} key={key}>
        <span>{title} <span aria-hidden="true">→</span></span><strong>{stats.data[key]}</strong></Link>)}</div>}
    </section>
    <section aria-labelledby="operations-shortcuts">
      <h2 id="operations-shortcuts">Manage operations</h2>
      <div className="ops-shortcuts">{[
        ['stock', 'Manage stock', 'Check availability and adjust stock.'],
        ['catalogue', 'Manage catalogue', 'Add or edit products and categories.'],
        ['network', 'Warehouses & staff', 'Manage pickup points and staff assignments.'],
        ['exceptions', 'Resolve exceptions', 'Review held batches and pending returns.']
      ].map(([section, title, description]) => <Link className="panel" key={section} to={`/operations/${section}`}>
        <strong>{title}</strong><span className="muted">{description}</span><span aria-hidden="true">→</span>
      </Link>)}</div>
    </section>
  </div>
}

function categoryFields(item = {}) {
  return [
    field('name', 'Category name', { defaultValue: item.name, maxLength: 120, placeholder: 'Personal care' }),
    field('slug', 'URL name', { defaultValue: item.slug, pattern: '[a-z0-9]+(-[a-z0-9]+)*', placeholder: 'personal-care', maxLength: 80 })
  ]
}

function withCurrent(values, id, title) {
  return id && !values.some(([value]) => value === id) ? [[id, title], ...values] : values
}

function productFields(categories, item = {}) {
  return [
    field('name', 'Product name', { defaultValue: item.name, maxLength: 120 }), field('sku', 'SKU', { defaultValue: item.sku, maxLength: 80 }),
    select('categoryId', 'Category', withCurrent(categories, item.categoryId, 'Current category'), { defaultValue: item.categoryId }),
    number('price', 'Price in ₹', { step: '.01', min: '.01', max: 1_000_000, defaultValue: item.pricePaise === undefined ? undefined : item.pricePaise / 100 }),
    { ...field('description', 'Description', { required: false, maxLength: 2000, rows: 3, defaultValue: item.description }), multiline: true },
    field('imageUrl', 'Image URL', { required: false, type: 'url', defaultValue: item.imageUrl ?? '' })
  ]
}

function productPayload({ name, sku, price, description, imageUrl, categoryId }) {
  return { name: name.trim(), sku: sku.trim().toUpperCase(), categoryId, pricePaise: paise(price), description: description.trim(), imageUrl: imageUrl.trim() || null }
}

function Catalogue() {
  const allCategories = useResource('/admin/categories?limit=100')
  const categories = useList('/admin/categories')
  const products = useList('/admin/products')
  const updateCategories = () => { categories.reload(); allCategories.reload() }
  const categoryOptions = options(allCategories.data?.items ?? [])
  return <div className="ops-grid">
    <Panel title="Categories">
      <AddRecord title="Add category"><Action title="Save category" path="/admin/categories" fields={categoryFields()} done={updateCategories} /></AddRecord>
      <List resource={categories}>{item => <EditRecord title="Save category" path="/admin/categories" item={item} summary={item.slug} fields={categoryFields(item)} done={updateCategories} />}</List>
      <Pager resource={categories} />
    </Panel>
    <Panel title="Products">
      <AddRecord title="Add product"><Action title="Save product" path="/admin/products" fields={productFields(categoryOptions)} payload={productPayload} done={products.reload} /></AddRecord>
      <List resource={products}>{item => <EditRecord title="Save product" path="/admin/products" item={item} summary={`${item.sku} · ${money(item.pricePaise)}`} fields={productFields(categoryOptions, item)} payload={productPayload} done={products.reload} />}</List>
      <Pager resource={products} />
    </Panel>
  </div>
}

function Visibility({ item, path, done }) {
  return <Action key={String(item.active)} title={item.active ? 'Deactivate' : 'Activate'} method="PATCH" path={`${path}/${recordId(item)}`} payload={() => ({ active: !item.active })} done={done} />
}

function warehouseFields(item = {}) {
  return [field('name', 'Name', { defaultValue: item.name, maxLength: 120 }), field('address', 'Address', { defaultValue: item.address, maxLength: 250 })]
}

const thresholdOptions = [['CUSTOMERS', 'Customers'], ['ORDERS', 'Orders (one per customer)'], ['VALUE_PAISE', 'Order value (₹)']]

function pickupFields(warehouses, item = {}) {
  const metric = item.thresholdConfig?.metric
  const amount = item.thresholdConfig?.value
  return [
    ...warehouseFields(item),
    select('warehouseId', 'Warehouse', withCurrent(warehouses, item.warehouseId, 'Current warehouse'), { defaultValue: item.warehouseId }),
    field('pincodes', 'Pincodes, separated by commas', { defaultValue: item.pincodes?.join(', ') }),
    number('latitude', 'Latitude', { step: 'any', min: -90, max: 90, defaultValue: item.location?.coordinates[1] }),
    number('longitude', 'Longitude', { step: 'any', min: -180, max: 180, defaultValue: item.location?.coordinates[0] }),
    select('metric', 'Batch threshold type', thresholdOptions, { defaultValue: metric }),
    number('threshold', 'Threshold amount', { min: '.01', step: '.01', defaultValue: metric === 'VALUE_PAISE' ? amount / 100 : amount }),
    number('feeCap', 'Fee cap (₹)', { min: 0, max: 1_000_000, step: '.01', defaultValue: item.feeCapPaise === undefined ? undefined : item.feeCapPaise / 100 }),
    number('baselineFee', 'Baseline fee (₹)', { min: 0, max: 1_000_000, step: '.01', defaultValue: item.baselineFeePaise === undefined ? undefined : item.baselineFeePaise / 100 }),
    number('maxWaitHours', 'Maximum batch wait (hours)', { min: 1, max: 720, defaultValue: item.maxWaitHours ?? 72 })
  ]
}

function pickupPayload({ name, address, warehouseId, pincodes, latitude, longitude, metric, threshold, feeCap, baselineFee, maxWaitHours }) {
  const value = metric === 'VALUE_PAISE' ? paise(threshold) : Number(threshold)
  if (!Number.isInteger(value)) throw new Error('Use a whole number for a customer or order threshold.')
  return {
    name: name.trim(), address: address.trim(), warehouseId,
    pincodes: pincodes.split(',').map(value => value.trim()).filter(Boolean),
    location: { coordinates: [Number(longitude), Number(latitude)] }, thresholdConfig: { metric, value },
    feeCapPaise: paise(feeCap), baselineFeePaise: paise(baselineFee), maxWaitHours: Number(maxWaitHours)
  }
}

function staffFields(warehouses, item, ownAccount) {
  return [
    field('name', 'Name', { defaultValue: item?.name, maxLength: 120 }),
    { ...field('phone', item ? 'New phone number (optional)' : 'Phone number', { type: 'tel', required: !item }), clearAfterSave: Boolean(item) },
    ...(!item ? [field('password', 'Temporary password', { type: 'password', minLength: 12, maxLength: 72, autoComplete: 'new-password' })] : []),
    ...(!ownAccount ? [select('role', 'Role', choices(['ADMIN', 'WAREHOUSE_MANAGER', 'DELIVERY']), { defaultValue: item?.role })] : []),
    select('warehouseId', 'Warehouse', withCurrent(warehouses, item?.warehouseId, 'Current warehouse'), { required: false, defaultValue: item?.warehouseId ?? '' })
  ]
}

function staffPayload({ name, phone, warehouseId, ...input }) {
  return { ...input, name: name.trim(), ...(phone.trim() && { phone: phone.trim() }), warehouseId: warehouseId || null }
}

function PickupAccessibility({ id, status, done }) {
  return <Action title="Update accessibility" path={`/admin/pickup-points/${id}/accessibility`} method="PATCH" fields={[
    select('status', 'Accessibility', choices(['ACCESSIBLE', 'INACCESSIBLE', 'PENDING_VERIFICATION']), { defaultValue: status })
  ]} done={done} />
}

function Network() {
  const { session } = useSession()
  const warehouses = useList('/admin/warehouses')
  const allWarehouses = useResource('/admin/warehouses?limit=100')
  const points = useList('/admin/pickup-points')
  const staff = useList('/admin/staff')
  const activeWarehouses = options((allWarehouses.data?.items ?? []).filter(item => item.active))
  const reloadWarehouses = () => { warehouses.reload(); allWarehouses.reload() }
  return <div className="ops-grid">
    <Panel title="Warehouses">
      <AddRecord title="Add warehouse"><Action title="Save warehouse" path="/admin/warehouses" fields={warehouseFields()} done={reloadWarehouses} /></AddRecord>
      <List resource={warehouses}>{item => <EditRecord title="Save warehouse" path="/admin/warehouses" item={item} summary={item.address} fields={warehouseFields(item)} done={reloadWarehouses} />}</List><Pager resource={warehouses} />
    </Panel>
    <Panel title="Pickup points">
      <AddRecord title="Add pickup point"><Action title="Save pickup point" path="/admin/pickup-points" fields={pickupFields(activeWarehouses)} payload={pickupPayload} done={points.reload} /></AddRecord>
      <List resource={points}>{point => <EditRecord title="Save pickup point" path="/admin/pickup-points" item={point} summary={`${label(point.accessibility?.status)} · ${point.pincodes.join(', ')}`} fields={pickupFields(activeWarehouses, point)} payload={pickupPayload} done={points.reload}>
        <PickupAccessibility id={recordId(point)} status={point.accessibility?.status} done={points.reload} />
      </EditRecord>}</List><Pager resource={points} />
    </Panel>
    <Panel title="Staff accounts">
      <AddRecord title="Add staff account"><Action title="Save staff account" path="/admin/staff" fields={staffFields(activeWarehouses)} payload={staffPayload} done={staff.reload} /></AddRecord>
      <List resource={staff}>{item => {
        const ownAccount = recordId(item) === session.user.id
        return <EditRecord title="Save staff account" path="/admin/staff" item={item} summary={`${label(item.role)} · ${item.phone ?? 'Phone not set'}`} fields={staffFields(activeWarehouses, item, ownAccount)} payload={staffPayload}
          done={staff.reload} allowVisibility={!ownAccount} />
      }}</List><Pager resource={staff} />
    </Panel>
  </div>
}

function Stock({ admin }) {
  const warehouseList = useResource(admin ? '/admin/warehouses?limit=100' : null)
  const products = useResource(admin ? '/admin/products?limit=100' : null)
  const [search, setSearch] = useState('')
  const stock = useList('/inventory' + (search ? '?search=' + encodeURIComponent(search) : ''))
  const reason = field('reason', 'Reason')
  return <div className="ops-grid">
    <Panel title="Inventory">
      <QueueSearch label="Find a product by name or SKU" search={search} apply={next => { stock.setPage(1); setSearch(next) }} />
      <List resource={stock} empty={search ? 'No stock records match your search.' : 'No stock records yet.'}>{item => <details className="stock-record"><summary>
        <QueueRecord title={item.productName || item.productId} status={item.available ? `${item.available} available` : 'Out of stock'} positive={item.available > 0}>
          {item.warehouseName && <small>{item.warehouseName}</small>}
        </QueueRecord>
        <span className="queue-disclosure-action">Adjust</span>
      </summary>
        <p className="muted">{item.unavailable} unavailable</p>
        <p className="muted">Enter changes to the counts. Use a minus sign to subtract stock.</p>
        <Action title="Adjust stock" path={`/inventory/${recordId(item)}`} method="PATCH" fields={[
          number('availableDelta', 'Available change', { defaultValue: 0 }), number('unavailableDelta', 'Unavailable change', { defaultValue: 0 }), reason
        ]} payload={data => ({ ...data, availableDelta: Number(data.availableDelta), unavailableDelta: Number(data.unavailableDelta) })}
          done={updated => { stock.reload(); return `Stock adjusted. ${updated.available} available · ${updated.unavailable} unavailable.` }} />
      </details>}</List><Pager resource={stock} />
    </Panel>
    {admin && <Panel title="Stock a product">
      <Action title="Add stock record" path="/inventory" fields={[
        select('warehouseId', 'Warehouse', options((warehouseList.data?.items ?? []).filter(item => item.active))),
        select('productId', 'Product', options(products.data?.items ?? [])), number('available', 'Available units', { min: 0 }), reason
      ]} payload={data => ({ ...data, available: Number(data.available) })} done={stock.reload} />
    </Panel>}
  </div>
}

function Batches({ admin }) {
  const [query, setQuery] = useSearchParams()
  const status = batchStatuses.includes(query.get('status')) ? query.get('status') : ''
  const batchPath = '/batches' + (status ? '?status=' + status : '')
  const batches = useList(batchPath)
  const queueQuery = status ? { status } : {}
  const batchId = query.get('batch')
  const selected = /^[a-f0-9]{24}$/i.test(batchId ?? '') ? batchId : null
  return <div className={`ops-grid ${selected ? 'batch-selected' : ''}`}><section className="panel ops-panel batch-queue"><h2>Batch queue</h2>
    <div className="queue-filter"><FormDropdown label="Batch status" placeholder="All statuses" options={choices(batchStatuses)} value={status}
      onChange={next => { batches.setPage(1); setQuery(next ? { status: next } : {}) }} /></div>
    <AddRecord title="Bulk batch actions">
    <BulkListAction title="Start all locked batches" listPath={batchPath} disabled={!batches.data?.total || Boolean(status && status !== 'LOCKED')}
      eligible={batch => batch.status === 'LOCKED'} apply={(api, id) => api(`/batches/${id}/prepare`, { method: 'POST', body: { status: 'PREPARING' } })}
      confirm="Start preparation for every locked batch in this queue?" done={batches.reload} />
    <BulkListAction title="Mark all packed batches ready" listPath={batchPath} disabled={!batches.data?.total || Boolean(status && status !== 'PREPARING')}
      eligible={batch => batch.status === 'PREPARING'} apply={async (api, id) => {
        const { picking } = await api(`/batches/${id}`)
        if (!picking || picking.packed !== picking.total) return false
        return api(`/batches/${id}/prepare`, { method: 'POST', body: { status: 'READY_FOR_TRIP', requirePacked: true } })
      }} confirm="Mark every fully packed batch in this queue ready for a trip?" done={batches.reload} />
    </AddRecord>
    <List resource={batches} empty={status ? 'No batches match this status.' : 'No batches in this queue yet.'}>{batch => <div className="queue-row">
      <QueueRecord title={`Batch ${recordId(batch).slice(-8)}`} status={label(batch.status)} positive={['READY_FOR_TRIP', 'COMPLETED'].includes(batch.status)}>
        <small>{dateTime(batch.createdAt)} · {batch.orderCount} {batch.orderCount === 1 ? 'checkout' : 'checkouts'}</small>
      </QueueRecord>
      <button className="button button-outline" aria-pressed={selected === recordId(batch)} onClick={() => setQuery({ ...queueQuery, batch: recordId(batch) })}>View batch</button></div>}</List>
    <Pager resource={batches} />
  </section>{selected && <BatchDetail key={selected} id={selected} admin={admin} reloadList={batches.reload} queueSearch={new URLSearchParams(queueQuery).toString()} />}</div>
}

function BatchDetail({ id, admin, reloadList, queueSearch }) {
  const [page, setPage] = useState(1)
  const path = `/batches/${id}`
  const detail = useResource(`${path}?page=${page}`, { keepDataOnError: true })
  const reload = () => { detail.reload(); reloadList() }
  const [savedStatus, setSavedStatus] = useState('')
  const updateStatus = status => { setSavedStatus(`Batch updated to ${label(status).toLowerCase()}.`); reload() }
  const batch = detail.data?.batch
  const orders = { ...detail, data: detail.data?.orders, error: '', page, setPage }
  const picking = detail.data?.picking
  const payments = detail.data?.payments
  const heading = useRef(null)
  useEffect(() => { heading.current.focus() }, [])
  return <section className="panel ops-panel batch-detail">
    <Link className="back-link" to={{ pathname: '/operations/batches', search: queueSearch }}>← Batch queue</Link>
    <h2 ref={heading} tabIndex={-1}>Batch {id.slice(-8)}</h2>
    {detail.loading && <p role="status">Loading batch…</p>}
    {detail.error && <div className="queue-refresh-error" role="alert"><p>{batch ? 'Could not refresh this batch. The last loaded details are shown below.' : detail.error}</p>
      <button className="button button-outline" type="button" onClick={detail.reload}>Retry</button></div>}
    {batch && <>
      <p className="status-pill">{label(batch.status)}</p>
      {savedStatus && <p className="notice" role="status">{savedStatus}</p>}
      <p>{batch.customerCount} {batch.customerCount === 1 ? 'customer' : 'customers'} · {batch.orderCount} {batch.orderCount === 1 ? 'checkout' : 'checkouts'}</p>
      {payments && <dl className="batch-payment">
        <div><dt>Total payments collected</dt><dd>{money(payments.gatewayPaise + payments.walletPaise)}</dd></div>
        <div><dt>Razorpay</dt><dd>{money(payments.gatewayPaise)}</dd></div>
        <div><dt>Wallet</dt><dd>{money(payments.walletPaise)}</dd></div>
      </dl>}
      {payments && <p className="muted">Amounts before refunds and settlement credits.</p>}
      {batch.isHeld && <p className="notice">On hold · {label(batch.heldReason) || 'Awaiting another trip'}</p>}
      {admin && batch.status === 'OPEN' && <Action title="Lock batch early" path={path + '/trigger'} fields={[field('reason', 'Reason for locking')]} confirm="Lock this batch to new orders?" done={() => updateStatus('LOCKED')} />}
      {batch.status === 'LOCKED' && <Action title="Start preparing" path={path + '/prepare'} payload={() => ({ status: 'PREPARING' })} done={() => updateStatus('PREPARING')} />}
      {batch.status === 'PREPARING' && <Action title="Mark ready for trip" path={path + '/prepare'} payload={() => ({ status: 'READY_FOR_TRIP' })} done={() => updateStatus('READY_FOR_TRIP')} />}
      {picking && <div className="notice batch-packing">
        <span role="status">{picking.packed} of {picking.total} product lines packed · {picking.total - picking.packed} remaining</span>
        {picking.total > 0 && <progress aria-label="Product lines packed" value={picking.packed} max={picking.total} />}
      </div>}
      {picking?.total > 0 && <div className="ops-inline-actions">
        <Action title="Mark all items packed" path={path + '/picking/all'} method="PATCH" payload={() => ({ packed: true })}
          confirm="Confirm that all available items in this batch are packed?" confirmLabel="Mark all packed"
          disabled={picking.packed === picking.total} done={({ updated }) => { reload(); return `${updated} product lines marked packed.` }} />
        <Action title="Undo all packed marks" path={path + '/picking/all'} method="PATCH" payload={() => ({ packed: false })}
          confirm="Clear every packed mark for this batch?" confirmLabel="Undo all packed marks"
          disabled={!picking.packed} done={({ updated }) => { reload(); return `${updated} packed marks cleared.` }} />
      </div>}
      {detail.data.pendingReturns > 0 && <BulkListAction title="Confirm all stock returns in this batch" listPath={path} nested="orders"
        eligible={order => order.returnStockPending} apply={confirmStockReturn} done={reload}
        confirm="Confirm that all pending items in this batch are physically back at the warehouse?" />}
      <h3>Orders</h3>
      <List resource={orders}>{order => <PickingOrder order={order} path={path} preparing={batch.status === 'PREPARING'} reload={reload} />}</List><Pager resource={orders} />
    </>}
  </section>
}

function PickingOrder({ order, path, preparing, reload }) {
  const orderId = recordId(order)
  const canPack = preparing && order.paymentStatus === 'PAID' && order.fulfilmentStatus === 'PREPARING'
  const lines = order.items.filter(item => item.quantity > (item.unavailableQuantity ?? 0))
  return <details><summary>Order {orderId.slice(-8)} · {label(order.fulfilmentStatus)}{canPack && ` · ${lines.filter(item => item.packed).length}/${lines.length} packed`}</summary>
    {order.items.map(item => {
      const unavailable = item.unavailableQuantity ?? 0
      const remaining = item.quantity - unavailable
      return <div className="ops-order-item" key={item.productId}>
        <p><strong>{item.name} × {item.quantity}</strong> · {money(item.pricePaise)} each · {money(item.pricePaise * item.quantity)}
          {unavailable > 0 && <> · {unavailable} unavailable</>}</p>
        {canPack && remaining > 0 && <>
          <p className="muted">{item.packed ? 'Packed' : 'To pack'}</p>
          <Action title={item.packed ? 'Undo packed' : 'Mark packed'} method="PATCH" path={path + '/picking'}
            payload={() => ({ orderId, productId: item.productId, packed: !item.packed })} done={reload} />
          <Action title="Record unavailable quantity" path={path + '/unavailable'} fields={[
            number('unavailableQuantity', 'Total unavailable', { min: unavailable + 1, max: item.quantity })
          ]} payload={data => ({ unavailableQuantity: Number(data.unavailableQuantity), orderId, productId: item.productId })} done={reload} />
        </>}
      </div>
    })}
    {order.returnStockPending && <Action title="Confirm stock returned" path={`/orders/${orderId}/receive-return`} done={reload} />}
  </details>
}

const activeTrip = status => ['DISPATCHED', 'IN_PROGRESS'].includes(status)
const activeStop = status => ['ARRIVED', 'WAITING'].includes(status)

function Trips({ admin }) {
  const [query, setQuery] = useSearchParams()
  const stage = admin && query.get('stage') === 'active' ? 'active' : ''
  const trips = useList('/trips' + (stage ? '?stage=active' : ''))
  const tripId = query.get('trip')
  const selected = /^[a-f0-9]{24}$/i.test(tripId ?? '') ? tripId : null
  const selectTrip = id => setQuery({ ...(stage && { stage }), trip: id })
  const tripQueue = !admin && trips.data ? { ...trips, data: { ...trips.data,
    items: [...trips.data.items].sort((left, right) => Number(activeTrip(right.status)) - Number(activeTrip(left.status)))
  }} : trips
  return <>
    {admin && <TripPlanner onPlan={trip => { selectTrip(recordId(trip)); trips.reload() }} />}
    <div className={`ops-grid ${!admin && selected ? 'driver-trip-selected' : ''}`}>
      <section className="panel ops-panel trip-queue"><h2>{admin ? 'Trip queue' : 'Assigned trips'}</h2>
        {admin && <div className="queue-filter"><FormDropdown label="Trip status" value={stage} placeholder="All trips" options={ [['active', 'Active trips']] }
          onChange={next => { trips.setPage(1); setQuery(next ? { stage: next } : {}) }} /></div>}
        <List resource={tripQueue} empty={stage ? 'No active trips.' : admin ? 'No trips planned yet.' : 'No trips assigned yet.'}>{trip => {
          const firstStop = trip.stops[0]
          const reference = `Trip ${recordId(trip).slice(-8)}`
          return <div className="queue-row">
            <QueueRecord title={!admin && firstStop?.name ? firstStop.name : reference} status={trip.settledAt ? 'Settled' : label(trip.status)}
              positive={activeTrip(trip.status) || Boolean(trip.settledAt)}>
              {!admin && firstStop?.name && <small>{reference}</small>}
              {firstStop?.plannedAt && <small>{dateTime(firstStop.plannedAt)}{trip.stops.length > 1 && ` · ${trip.stops.length} stops`}</small>}
            </QueueRecord>
          <button className={`button ${!admin && activeTrip(trip.status) && selected !== recordId(trip) ? 'button-dark' : 'button-outline'}`}
            aria-pressed={selected === recordId(trip)} onClick={() => selectTrip(recordId(trip))}>Open trip</button></div>
        }}</List>
        <Pager resource={trips} />
      </section>
      {selected && <TripDetail key={selected} id={selected} admin={admin} reloadList={trips.reload} />}
    </div>
  </>
}

function pickupInThirtyMinutes() {
  const pickup = new Date(Date.now() + 30 * 60_000)
  // datetime-local expects wall-clock time, while the API receives an ISO timestamp.
  return new Date(pickup.getTime() - pickup.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function TripPlanner({ onPlan }) {
  const warehouses = useResource('/admin/warehouses?limit=100')
  const staff = useResource('/admin/staff?limit=100')
  const points = useResource('/admin/pickup-points?limit=100')
  const [warehouse, setWarehouse] = useState('')
  const [plannedAt, setPlannedAt] = useState(pickupInThirtyMinutes)
  const matching = resource => (resource.data?.items ?? []).filter(item => item.active && item.warehouseId === warehouse)
  const exclusions = count => count ? ` ${count} ${count === 1 ? 'batch needs' : 'batches need'} accessibility review.` : ''
  return <Panel title="Plan a trip">
    {[warehouses, staff, points].map((resource, index) => resource.error && <p key={index} role="alert">{resource.error}</p>)}
    <Action title="Plan trip" path="/trips/plan" keepValues fields={[
      select('warehouseId', 'Warehouse', options((warehouses.data?.items ?? []).filter(item => item.active)), { value: warehouse, onChange: setWarehouse }),
      select('driverId', 'Driver', options(matching(staff).filter(item => item.role === 'DELIVERY' && item.phone))),
      select('anchorPickupPointId', 'Anchor pickup point', options(matching(points))),
      field('plannedAt', 'Planned time', { type: 'datetime-local', value: plannedAt, onChange: event => setPlannedAt(event.target.value) })
    ]} payload={data => ({ ...data, plannedAt: new Date(data.plannedAt).toISOString() })} done={result => {
      if (!result.trip) return 'No batches were available to plan.' + exclusions(result.excluded.length)
      onPlan(result.trip)
      setPlannedAt(pickupInThirtyMinutes())
      return 'Trip planned.' + exclusions(result.excluded.length)
    }} />
    <button type="button" className="text-button" onClick={() => setPlannedAt(pickupInThirtyMinutes())}>Set planned time to 30 minutes from now</button>
  </Panel>
}

function TripDetail({ id, admin, reloadList }) {
  const path = `/trips/${id}`
  const detail = useResource(path)
  const trip = detail.data
  const live = activeTrip(trip?.status)
  const hasActiveStop = trip?.stops.some(stop => activeStop(stop.status))
  const nextStop = live ? trip.stops.find(stop => activeStop(stop.status)) ?? trip.stops.find(stop => stop.status === 'PLANNED') : undefined
  const finishedStops = trip?.stops.filter(stop => ['COMPLETED', 'SKIPPED', 'EXCEPTION'].includes(stop.status)).length
  const heading = useRef(null)
  const refreshTrip = detail.reload
  const reload = () => { detail.reload(); reloadList() }
  useEffect(() => {
    if (!admin) heading.current.focus()
  }, [admin])
  useEffect(() => {
    if (!hasActiveStop) return
    const timer = setInterval(refreshTrip, 30_000)
    return () => clearInterval(timer)
  }, [hasActiveStop, refreshTrip])
  return <section className="panel ops-panel trip-detail">
    {!admin && <Link className="back-link" to="/operations/trips">← Assigned trips</Link>}
    <h2 ref={heading} tabIndex={admin ? undefined : -1}>Trip {id.slice(-8)}</h2>
    {detail.loading && <p role="status">Loading trip…</p>}
    {detail.error && <p role="alert">{detail.error}</p>}
    {trip && <>
      <div className="trip-meta"><span className={`status-pill ${live ? 'status-paid' : ''}`}>{trip.settledAt ? 'Settled' : label(trip.status)}</span>
        {(admin || !live) && trip.stops[0]?.plannedAt && <span className="muted">First stop {dateTime(trip.stops[0].plannedAt)}</span>}</div>
      {admin && trip.status === 'PLANNING' && <Action title="Confirm trip" path={path + '/confirm'} done={reload} />}
      {admin && trip.status === 'CONFIRMED' && <Action title="Dispatch trip" path={path + '/dispatch'} confirm="Dispatch this trip and make pickup codes available to customers?" done={reload} />}
      <h3>Pickup stops</h3>
      {!admin && trip.stops.length > 0 && <div className="trip-progress">
        <span>{finishedStops} of {trip.stops.length} stops closed</span>
        <progress aria-label="Stops closed" value={finishedStops} max={trip.stops.length} />
      </div>}
      {trip.stops.length === 0 && <p className="muted">No pickup stops remaining.</p>}
      {trip.stops.map(stop => <Stop key={recordId(stop)} stop={stop} path={`${path}/stops/${recordId(stop)}`} driver={!admin} live={live}
        next={!admin && nextStop === stop} serverNow={trip.serverNow} done={reload} />)}
      <Expenses path={path} trip={trip} admin={admin} reload={reload} />
    </>}
  </section>
}

function Stop({ stop, path, driver, live, next, serverNow, done }) {
  const [expanded, setExpanded] = useState(null)
  const status = stop.status
  const open = expanded && expanded.status === status ? expanded.open : next
  const atPickup = live && activeStop(status)
  const seconds = useRemainingSeconds(open && atPickup ? stop.pickupDeadline : null, serverNow)
  const countdown = seconds === null ? '' : clockTime(seconds)
  return <details className={`ops-stop ${next ? 'ops-stop-next' : ''}`} open={open} onToggle={event => {
    if (event.currentTarget.open !== open) setExpanded({ status, open: event.currentTarget.open })
  }}>
    <summary><span>{stop.name}</span> <small>{next && status === 'PLANNED' ? 'Next stop' : label(status)}</small></summary>
    {(!driver || !atPickup) && <p className="muted">{dateTime(stop.plannedAt)}</p>}
    {atPickup && countdown && <p className={`notice pickup-countdown ${seconds === 0 ? 'pickup-countdown-ended' : ''}`} role="timer" aria-label="Pickup window">
      <span>{seconds > 0 ? 'Pickup time remaining' : 'Pickup window ended'}</span>{seconds > 0 && <strong>{countdown}</strong>}
    </p>}
    {driver && live && status === 'PLANNED' && <Action title="Mark arrived" path={path} method="PATCH" payload={() => ({ status: 'ARRIVED' })} done={done} />}
    {open && <StopOrders path={path} status={status} driver={driver} canVerify={driver && atPickup && seconds > 0} />}
    {driver && live && (status === 'PLANNED' || atPickup) && <details className="stop-tools">
      <summary>Manage this stop</summary><div className="stop-actions">
      {status === 'ARRIVED' && <Action secondary title="Start waiting" path={path} method="PATCH" payload={() => ({ status: 'WAITING' })} done={done} />}
      {atPickup && <Action secondary title="Complete stop" path={path} method="PATCH" payload={() => ({ status: 'COMPLETED' })} confirm="Complete this pickup stop?" done={done} />}
      {(status === 'PLANNED' || atPickup) && <Action secondary title="Report inaccessible" path={path + '/report-inaccessible'} confirm="Report this stop as inaccessible? Its remaining orders will be returned." done={done} />}
    </div></details>}
  </details>
}

function StopOrders({ path, status, driver, canVerify }) {
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [pickupFilter, setPickupFilter] = useState('')
  const [pickupResult, setPickupResult] = useState(null)
  const listRoot = useRef(null)
  const query = new URLSearchParams({ grouped: 'true', page: String(page), ...(search && { search }), ...(pickupFilter && { pickup: pickupFilter }) })
  const resource = useResource(`${path}/orders?${query}`)
  const orders = { ...resource, page, setPage }
  useEffect(() => { resource.reload() }, [status, resource.reload])
  useEffect(() => {
    if (resource.data) setPage(current => Math.min(current, Math.max(1, Math.ceil(resource.data.total / resource.data.limit))))
  }, [resource.data])
  return <div ref={listRoot}>
    {driver && <div className="pickup-filters">
      <QueueSearch label="Find customer or order reference" search={search} maxLength={120}
        apply={next => { setPage(1); setSearch(next); setPickupResult(null) }} />
      <div className="filter-buttons" role="group" aria-label="Pickup status">
        {[['', 'All'], ['awaiting', 'Awaiting pickup'], ['collected', 'Collected']].map(([value, title]) =>
          <button className="button button-outline" type="button" key={value} aria-pressed={pickupFilter === value}
            onClick={() => { setPage(1); setPickupFilter(value); setPickupResult(null) }}>{title}</button>)}
      </div>
    </div>}
    {pickupResult && <p className="notice" role="status">{pickupResult.count === 1 ? 'Order collected.' : `${pickupResult.count} orders collected with one code.`}</p>}
    <List resource={orders} empty={search || pickupFilter ? 'No pickups match these filters.' : 'No orders at this stop.'}>{pickup => {
      const items = pickup.orders ?? [pickup]
      const collected = pickupResult?.ids.has(recordId(pickup))
      const pickupStatus = collected && pickup.fulfilmentStatus === 'AT_PICKUP_POINT' ? 'COLLECTED' : pickup.fulfilmentStatus
      const reference = items.length === 1 ? `Order ${recordId(items[0]).slice(-8)}` : `${items.length} orders · One pickup code`
      return <div className={driver ? 'pickup-card' : undefined} data-pickup-id={driver ? recordId(pickup) : undefined} tabIndex={driver ? -1 : undefined}>
        {driver ? <>
          <div className="pickup-card-heading">
            <strong>{pickup.customerName || 'Customer'}</strong>
            <span className={`status-pill ${pickupStatus === 'COLLECTED' ? 'status-paid' : ''}`}>{label(pickupStatus)}</span>
          </div>
          <div className="muted pickup-customer-id">Customer ID <code>{pickup.customerId}</code></div>
          {!collected && pickupStatus !== 'COLLECTED' && pickup.customerPhone &&
            <a className="button button-outline pickup-call" href={'tel:' + pickup.customerPhone}>Call customer <span>{pickup.customerPhone}</span></a>}
          <strong className="pickup-reference">{reference}</strong>
        </> : <strong>{reference} · {label(pickupStatus)}</strong>}
        <div className={driver ? 'pickup-items' : undefined}>{items.map(order => <p key={recordId(order)}>
          {items.length > 1 && <strong>Order {recordId(order).slice(-8)} · </strong>}
          {order.items.map(item => `${item.name} × ${item.quantity}`).join(', ')}
        </p>)}</div>
        {canVerify && pickupStatus === 'AT_PICKUP_POINT' && <div className="pickup-verify"><Action title={items.length === 1 ? 'Verify pickup' : `Verify all ${items.length} orders`}
          path={path + '/verify-pickup'} fields={[
            field('code', 'Pickup code', { pattern: '[0-9]{6}', maxLength: 6, inputMode: 'numeric', autoComplete: 'off' })
          ]} payload={data => ({ ...data, orderId: recordId(pickup) })} done={result => {
            const ids = result.orderIds ?? [result.orderId]
            setPickupResult(previous => ({ count: ids.length, ids: new Set([...(previous?.ids ?? []), ...ids]) }))
            const cards = [...(listRoot.current?.querySelectorAll('[data-pickup-id]') ?? [])]
            const index = cards.findIndex(card => card.dataset.pickupId === recordId(pickup))
            const adjacent = index < 0 ? null : cards[index + 1] ?? cards[index - 1] ?? (pickupFilter !== 'awaiting' ? cards[index] : null)
            const focusTarget = adjacent ?? listRoot.current?.querySelector('[aria-pressed="true"]')
            focusTarget?.focus({ preventScroll: true })
            resource.reload()
          }} /></div>}
      </div>
    }}</List><Pager resource={orders} />
  </div>
}

function Expenses({ path, trip, admin, reload }) {
  const expenses = useList(path + '/expenses')
  const [submissionKey, setSubmissionKey] = useState(() => crypto.randomUUID())
  const canSettle = admin && trip.status === 'COMPLETED' && trip.dispatchedAt && !trip.settledAt
  return <section className="ops-expenses">
    <h3>Trip expenses</h3>
    {admin && !trip.settledAt && expenses.data?.total > 0 && <div className="ops-inline-actions">
      {['APPROVED', 'REJECTED'].map(status => <BulkListAction key={status}
        title={status === 'APPROVED' ? 'Approve all pending expenses' : 'Reject all pending expenses'}
        listPath={path + '/expenses'} eligible={expense => expense.status === 'PENDING'}
        apply={(api, id) => api(`${path}/expenses/${id}/approve`, { method: 'POST', body: { status } })}
        confirm={status === 'APPROVED' ? 'Approve every pending expense for this trip?' : 'Reject every pending expense for this trip?'}
        done={expenses.reload} />)}
    </div>}
    {!admin && trip.dispatchedAt && !trip.settledAt && <Action key={submissionKey} title="Upload receipt" path={path + '/expenses'} fields={[
      field('description', 'Expense description'), number('amount', 'Amount in ₹', { min: '.01', step: '.01' }),
      field('receipt', 'Receipt (JPG or PNG, up to 3 MB)', { type: 'file', accept: 'image/jpeg,image/png' })
    ]} payload={(_, data) => {
      if (data.get('receipt').size > 3 * 1024 * 1024) throw new Error('Choose a receipt no larger than 3 MB.')
      data.set('amountPaise', String(paise(data.get('amount'))))
      data.delete('amount')
      data.set('submissionKey', submissionKey)
      return data
    }} done={() => { setSubmissionKey(crypto.randomUUID()); expenses.reload() }} />}
    <List resource={expenses}>{expense => {
      const endpoint = `${path}/expenses/${recordId(expense)}`
      return <div><strong>{expense.description} · {money(expense.amountPaise)}</strong><small>{label(expense.status)}</small>
        <Receipt path={endpoint + '/receipt'} />
        {admin && expense.status === 'PENDING' && !trip.settledAt && <div className="ops-inline-actions">
          <Action title="Approve" path={endpoint + '/approve'} payload={() => ({ status: 'APPROVED' })} done={expenses.reload} />
          <Action title="Reject" path={endpoint + '/approve'} payload={() => ({ status: 'REJECTED' })} confirm="Reject this expense?" done={expenses.reload} />
        </div>}
      </div>
    }}</List><Pager resource={expenses} />
    {canSettle && <Action title="Settle trip" path={path + '/settle'} confirm="Settle this trip?" done={reload} />}
  </section>
}

function Receipt({ path }) {
  const { api } = useSession()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [url, setUrl] = useState('')
  return <div>
    <button type="button" className="text-button" disabled={busy} onClick={async () => {
      setBusy(true); setError(''); setUrl('')
      try { setUrl((await api(path)).url) }
      catch (failure) { setError(failure.message) }
      finally { setBusy(false) }
    }}>{busy ? 'Loading receipt…' : 'Get receipt link'}</button>
    {url && <p><a href={url} target="_blank" rel="noreferrer">Open receipt</a></p>}
    {error && <p role="alert">{error}</p>}
  </div>
}

function PendingPayments() {
  const orders = useList('/admin/pending-payments')
  return <Panel title="Orders awaiting payment">
    <List resource={orders} empty="No orders are awaiting payment.">{order => <>
      <div><strong>Order #{recordId(order).slice(-6).toUpperCase()}</strong>
        <small>Placed {dateTime(order.createdAt)}</small>
        {order.expiresAt && <small>Reservation ends {dateTime(order.expiresAt)}</small>}</div>
      <strong>{money(order.gatewayPaise)} due</strong>
    </>}</List><Pager resource={orders} />
  </Panel>
}

function Disputes() {
  const [query, setQuery] = useSearchParams()
  const stage = query.get('stage') === 'open' ? 'open' : ''
  const cases = useList('/admin/disputes' + (stage ? '?stage=open' : ''))
  const [selected, setSelected] = useState(null)
  return <div className="ops-grid">
    <Panel title="Delivery fee disputes">
      <div className="queue-filter"><FormDropdown label="Dispute status" value={stage} placeholder="All disputes" options={ [['open', 'Open and in review']] }
        onChange={next => { setSelected(null); cases.setPage(1); setQuery(next ? { stage: next } : {}) }} /></div>
      <BulkListAction title="Start review for all open cases" listPath="/admin/disputes" disabled={!cases.data?.total}
        eligible={item => item.status === 'OPEN'} apply={(api, id) => api(`/admin/disputes/${id}`, { method: 'PATCH', body: { status: 'IN_REVIEW' } })}
        confirm="Move every open dispute to In review?" done={cases.reload} />
      <List resource={cases} empty={stage ? 'No open disputes.' : 'No disputes yet.'}>{item => <>
        <div><strong>Case {recordId(item).slice(-8)}</strong><small>{label(item.status)} · {dateTime(item.createdAt)}</small></div>
        <button className="button button-outline" aria-pressed={selected === recordId(item)} onClick={() => setSelected(recordId(item))}>View case</button>
      </>}</List>
      <Pager resource={cases} />
    </Panel>
    {selected && <DisputeDetail key={selected} id={selected} reloadList={cases.reload} />}
  </div>
}

function DisputeDetail({ id, reloadList }) {
  const path = `/admin/disputes/${id}`
  const detail = useResource(path)
  const reload = () => { detail.reload(); reloadList() }
  const dispute = detail.data?.dispute
  const settlement = dispute?.settlementId
  return <Panel title={`Case ${id.slice(-8)}`}>
    {detail.loading && <p role="status">Loading case…</p>}
    {detail.error && <p role="alert">{detail.error}</p>}
    {dispute && <>
      <p className="status-pill">{label(dispute.status)}</p>
      <h3>Customer message</h3>
      <p className="case-text">{dispute.message}</p>
      <h3>Delivery fee breakdown</h3>
      <dl className="case-fees">
        <div><dt>Delivery fee paid</dt><dd>{money(settlement.paidFeePaise)}</dd></div>
        <div><dt>Customer share</dt><dd>{money(settlement.chargedSharePaise)}</dd></div>
        <div><dt>Wallet credit</dt><dd>{money(settlement.walletCreditPaise)}</dd></div>
      </dl>
      <h3>Trip receipts</h3>
      {detail.data.receipts.length ? <ul className="item-list ops-list">
        {detail.data.receipts.map(expense => <li key={recordId(expense)}><div>
          <strong>{expense.description} · {money(expense.amountPaise)}</strong><small>{label(expense.status)}</small>
          <Receipt path={`/trips/${settlement.tripId}/expenses/${recordId(expense)}/receipt`} />
        </div></li>)}
      </ul> : <p className="muted">No receipts for this trip.</p>}
      {dispute.resolution && <><h3>Admin response</h3><p className="case-text">{dispute.resolution}</p></>}
      {dispute.status === 'OPEN' && <Action title="Start review" path={path} method="PATCH" payload={() => ({ status: 'IN_REVIEW' })} done={reload} />}
      {['OPEN', 'IN_REVIEW'].includes(dispute.status) && <Action title="Close case" path={path} method="PATCH" fields={[
        select('status', 'Outcome', choices(['RESOLVED', 'REJECTED'])),
        { ...field('resolution', 'Response to customer', { rows: 3, maxLength: 1000 }), multiline: true }
      ]} confirm="Close this case and share your response with the customer?" done={reload} />}
    </>}
  </Panel>
}

const exceptionKinds = [
  ['held', 'Held batches'], ['pickup', 'Pickup points to verify'], ['returns', 'Pending returns']
]

function Exceptions() {
  const [kind, setKind] = useState('held')
  return <Panel title="Exceptions">
    <div className="filter-buttons" role="group" aria-label="Exception types">
      {exceptionKinds.map(([value, title]) => <button key={value} type="button" className="button button-outline"
        aria-pressed={kind === value} onClick={() => setKind(value)}>{title}</button>)}
    </div>
    <ExceptionList key={kind} kind={kind} />
  </Panel>
}

function ExceptionList({ kind }) {
  const queue = useList(`/admin/exceptions?kind=${kind}`)
  const { data } = queue

  return <>
    {queue.error && <button className="button button-outline" onClick={queue.reload}>Try again</button>}
    {kind === 'returns' && <BulkListAction title="Confirm all stock returns" listPath="/admin/exceptions?kind=returns"
      disabled={!data?.total} eligible={() => true} apply={confirmStockReturn} done={queue.reload}
      confirm="Confirm that all items in Pending returns are physically back at their warehouses?" />}
    {kind === 'pickup' && data?.total > 0 && <BulkListAction title="Update all pickup points" listPath="/admin/exceptions?kind=pickup"
      eligible={() => true} fields={[select('status', 'Accessibility', choices(['ACCESSIBLE', 'INACCESSIBLE', 'PENDING_VERIFICATION']))]}
      apply={(api, id, body) => api(`/admin/pickup-points/${id}/accessibility`, { method: 'PATCH', body })}
      done={queue.reload} confirm="Apply this accessibility status to every point in the verification queue?" />}
    <List resource={queue} empty={{ held: 'No held batches.', pickup: 'All active pickup points have a current accessibility check.', returns: 'No stock returns pending.' }[kind]}>{item => {
      const id = recordId(item)
      if (kind === 'held') return <>
        <div><strong>{item.pickupName ?? 'Pickup point'} · Batch {id.slice(-8)}</strong>
          <small>{item.warehouseName}</small>
          <span>{label(item.heldReason) || 'Awaiting a trip'} · {item.orderCount} {item.orderCount === 1 ? 'order' : 'orders'} · {item.heldAttempts} {item.heldAttempts === 1 ? 'attempt' : 'attempts'}</span>
          {item.heldSince && <small>Held since {dateTime(item.heldSince)}</small>}
        </div>
        <div className="ops-inline-actions">
          <Link className="button button-outline" to={`/operations/batches?batch=${id}`}>Review batch</Link>
          <Link className="button button-outline" to="/operations/trips">Trip planner</Link>
        </div>
      </>
      if (kind === 'pickup') return <details className="ops-edit">
        <summary>{item.name} · {item.status === 'STALE' ? 'Verification expired' : label(item.status)}</summary>
        <p>{item.address}</p>
        {item.checkedAt && <p className="muted">Last checked {dateTime(item.checkedAt)}</p>}
        <PickupAccessibility id={id} status={item.status === 'STALE' ? '' : item.status} done={queue.reload} />
      </details>
      return <>
        <div><strong>Order {id.slice(-8)} · {label(item.status)}</strong>
          <small>{[item.warehouseName, item.pickupName].filter(Boolean).join(' · ')}</small>
          {item.batchId && <Link to={`/operations/batches?batch=${item.batchId}`}>Review batch</Link>}
        </div>
        <Action title="Confirm stock returned" path={`/orders/${id}/receive-return`}
          confirm="Confirm the remaining items are back at the warehouse?" confirmLabel="Confirm return" done={queue.reload} />
      </>
    }}</List>
    <Pager resource={queue} />
  </>
}

function AuditLog() {
  const [filters, setFilters] = useState('')
  const events = useList('/admin/audit-logs?limit=20' + (filters ? '&' + filters : ''))
  return <Panel title="Audit log">
    <form className="stack ops-audit-filters" onSubmit={event => {
      event.preventDefault()
      const input = new FormData(event.currentTarget)
      const action = input.get('action').trim().toUpperCase().replace(/ +/g, '_')
      const targetId = input.get('targetId').trim()
      events.setPage(1)
      setFilters(new URLSearchParams({ ...(action && { action }), ...(targetId && { targetId }) }).toString())
    }} onReset={() => { events.setPage(1); setFilters('') }}>
      <div className="ops-fields">
        <label>Action starts with<input name="action" pattern="[A-Za-z0-9_ ]{0,80}" maxLength={80} placeholder="e.g. Trip" /></label>
        <label>Target ID<input name="targetId" pattern="[a-fA-F0-9]{24}" maxLength={24} /></label>
      </div>
      <div className="ops-inline-actions">
        <button className="button button-dark">Apply filters</button>
        <button type="reset" className="button button-outline">Clear filters</button>
      </div>
    </form>
    {events.error && <button className="button button-outline" onClick={events.reload}>Try again</button>}
    <List resource={events} empty="No audit entries match these filters.">{entry => <div>
      <strong>{label(entry.action)}</strong>
      <small>{dateTime(entry.createdAt)} · {entry.actorName || 'Unnamed account'}{entry.actorRole && ` · ${label(entry.actorRole)}`}</small>
      <details className="audit-entry">
        <summary>Record details</summary>
        <dl className="case-fees">
          <div><dt>Actor ID</dt><dd>{entry.actorId}</dd></div>
          <div><dt>Target ID</dt><dd>{entry.targetId}</dd></div>
          {entry.reason && <div><dt>Reason</dt><dd className="case-text">{entry.reason}</dd></div>}
        </dl>
      </details>
    </div>}</List>
    <Pager resource={events} />
  </Panel>
}

const deliveryFields = [
  ['radiusKm', 'Trip search radius (km)', { min: 0, max: 100, step: 'any' }],
  ['maxOrders', 'Maximum orders per trip', { min: 1, max: 500 }],
  ['maxStops', 'Maximum stops per trip', { min: 1, max: 20 }],
  ['accessibilityMinutes', 'Accessibility confirmation valid for (minutes)', { min: 1, max: 720 }],
  ['pickupMinutes', 'Customer pickup window (minutes)', { min: 1, max: 60 }],
  ['holdHours', 'Maximum hold time (hours)', { min: 1, max: 720 }],
  ['holdAttempts', 'Maximum hold attempts', { min: 1, max: 10 }]
]

function DeliverySettings() {
  const settings = useResource('/admin/settings')
  return <div className="ops-settings">
    <Panel title="Delivery settings">
      {settings.loading && <p role="status">Loading settings…</p>}
      {settings.error && <div role="alert"><p>{settings.error}</p><button type="button" className="button button-outline" onClick={settings.reload}>Try again</button></div>}
      {settings.data && <>
        <p className="muted">Set the rules for planning trips, confirming pickup access, and holding orders.</p>
        <Action title="Save delivery settings" path="/admin/settings" method="PATCH" fields={deliveryFields.map(([name, title, props]) =>
          number(name, title, { ...props, defaultValue: settings.data[name] }))}
          payload={input => Object.fromEntries(Object.entries(input).map(([key, value]) => [key, Number(value)]))}
          done={settings.reload} keepValues changedOnly />
      </>}
    </Panel>
  </div>
}

export function Operations() {
  const { session } = useSession()
  const { section } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  if (session === undefined) return <p className="page inner-page" role="status">Loading your account…</p>
  if (!session) return <Navigate to="/sign-in" state={{ from: location.pathname + location.search }} replace />
  const role = session.user.role
  const menu = sections[role]
  if (!menu) return <Navigate to="/shop" replace />
  if (!menu.some(([key]) => section === key)) return <Navigate to={`/operations/${menu[0][0]}`} replace />
  const admin = role === 'ADMIN'
  const driver = role === 'DELIVERY'
  const sectionTitle = menu.find(([key]) => section === key)[1]
  return <div className="page inner-page operations">
    <div className="page-heading"><div><h1>{driver ? 'Delivery trips' : sectionTitle}</h1><p className="muted">{session.user.name} · {driver ? 'Driver' : label(role)}</p></div></div>
    {!driver && <nav className={`ops-nav ${admin ? 'ops-admin-tabs' : ''}`} aria-label="Operations">{menu.map(([key, title]) => <NavLink key={key} to={`/operations/${key}`}>{title}</NavLink>)}</nav>}
    {admin && <nav className="ops-mobile-nav" aria-label="Operations">
      <Dropdown label="Operations section" display={sectionTitle} groups={adminGroups.map(([title, keys]) => ({
        title, options: keys.map(key => menu.find(([id]) => id === key)), selected: section, onSelect: next => navigate(`/operations/${next}`)
      }))} />
    </nav>}
    {section === 'overview' && <Overview />}
    {section === 'catalogue' && <Catalogue />}
    {section === 'network' && <Network />}
    {section === 'stock' && <Stock admin={admin} />}
    {section === 'batches' && <Batches admin={admin} />}
    {section === 'trips' && <Trips admin={admin} />}
    {section === 'exceptions' && <Exceptions />}
    {section === 'payments' && <PendingPayments />}
    {section === 'disputes' && <Disputes />}
    {section === 'settings' && <DeliverySettings />}
    {section === 'audit' && <AuditLog />}
  </div>
}
