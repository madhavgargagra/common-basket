import React, { createContext, useContext, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { dateTime, label, loadRazorpay, money } from './api'
import { useResource, useSession } from './session'
import { Dropdown } from './dropdown'
import { clockTime, useRemainingSeconds } from './countdown'

const CartContext = createContext(null)
const FavouritesContext = createContext(null)
const nameSortOptions = [
  ['name-asc', 'Name A to Z'],
  ['name-desc', 'Name Z to A']
]
const priceSortOptions = [
  ['price-asc', 'Price low to high'],
  ['price-desc', 'Price high to low']
]

export function CartProvider({ scope, children }) {
  const key = 'common-basket-cart:' + scope
  const [entries, setEntries] = useState(() => {
    if (!scope) return []
    try {
      const stored = JSON.parse(localStorage.getItem(key) || '[]')
      return Array.isArray(stored) ? stored.filter(item => typeof item.id === 'string' && Number.isInteger(item.quantity) && item.quantity > 0) : []
    } catch { return [] }
  })
  useEffect(() => {
    if (!scope) return
    try { localStorage.setItem(key, JSON.stringify(entries)) } catch { /* The basket stays available in this tab. */ }
  }, [scope, key, entries])
  function change(product, amount) {
    setEntries(previous => {
      const entry = previous.find(item => item.id === product.id)
      if (!entry && previous.length >= 30) return previous
      const current = entry?.quantity ?? 0
      const quantity = amount < 0 ? Math.max(0, current + amount) :
        Math.max(current, Math.min(100, product.available, current + amount))
      if (!quantity) return previous.filter(item => item.id !== product.id)
      const next = { ...product, quantity }
      return entry ? previous.map(item => item.id === product.id ? next : item) : [...previous, next]
    })
  }
  return <CartContext.Provider value={{ entries, change, replace: setEntries, clear: () => setEntries([]) }}>{children}</CartContext.Provider>
}

export const useCart = () => useContext(CartContext)

export function FavouritesProvider({ userId, children }) {
  const key = 'common-basket-favourites:' + userId
  const [favourites, setFavourites] = useState(() => {
    if (!userId) return new Set()
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? '[]')
      return new Set(Array.isArray(stored)
        ? stored.filter(id => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id)).map(id => id.toLowerCase())
        : [])
    } catch { return new Set() }
  })
  useEffect(() => {
    if (!userId) return
    try { localStorage.setItem(key, JSON.stringify([...favourites])) } catch { /* Favourites stay available in this tab. */ }
  }, [favourites, key, userId])
  function toggleFavourite(id) {
    setFavourites(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  return <FavouritesContext.Provider value={{ favourites, toggleFavourite }}>{children}</FavouritesContext.Provider>
}

export function HeartIcon() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none">
    <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78Z"
      stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
  </svg>
}

function Feedback({ resource, loading = 'Loading…' }) {
  if (resource.loading) return <p role="status" className="muted">{loading}</p>
  if (!resource.error) return null
  return <div className="feedback" role="alert"><p>{resource.error}</p><button className="button button-outline" onClick={resource.reload}>Try again</button></div>
}

function Quantity({ product, quantity, change, compact = false }) {
  return quantity ? <div className="quantity" aria-label={`Quantity for ${product.name}`}>
    <button type="button" aria-label={`Remove one ${product.name}`} onClick={() => change(product, -1)}>−</button>
    <span aria-live="polite">{quantity}</span>
    <button type="button" disabled={quantity >= Math.min(100, product.available)}
      aria-label={`Add one ${product.name}`} onClick={() => change(product, 1)}>+</button>
  </div> : <button type="button" className={compact ? 'card-add' : 'button button-dark'} disabled={!product.available}
    aria-label={product.available ? `Add ${product.name} to basket` : `${product.name} is out of stock`}
    onClick={() => change(product, 1)}>
    {product.available ? (compact ? 'Add to Basket' : 'Add to basket') : 'Out of stock'}
  </button>
}

export function Address() {
  const { api, session, updateUser } = useSession()
  const navigate = useNavigate()
  const { state } = useLocation()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const user = session.user
  const backTo = state?.returnToWishlist ?? (state?.returnToBasket ? '/cart' : state?.returnToAccount ? '/account' : state?.returnToProduct ?? '/shop')
  const backLabel = state?.returnToWishlist ? 'wishlist' : state?.returnToBasket ? 'basket' : state?.returnToAccount ? 'account' : state?.returnToProduct ? 'product' : 'shop'
  const returnToPreviousPage = state?.returnToWishlist || state?.returnToBasket || state?.returnToAccount
  return <div className="page inner-page form-page">
    <Link className="back-link" to={backTo}>Back to {backLabel}</Link>
    <h1>Set your pickup area</h1>
    <p className="muted">Your address helps us match you to a nearby pickup point.</p>
    <form className="panel stack" onSubmit={async event => {
      event.preventDefault()
      const { name, ...address } = Object.fromEntries(new FormData(event.currentTarget))
      setBusy(true); setError('')
      try {
        const result = await api('/users/me/address', { method: 'PATCH', body: { name, address } })
        updateUser(result.user)
        navigate(backTo, { replace: true })
      } catch (failure) { setError(failure.message) }
      finally { setBusy(false) }
    }}>
      <label>Full name<input name="name" defaultValue={user.name} autoComplete="name" maxLength={120} required /></label>
      <label>Address line<input name="line" defaultValue={user.address?.line} autoComplete="address-line1" maxLength={250} required /></label>
      <div className="form-row">
        <label>Area<input name="area" defaultValue={user.address?.area} autoComplete="address-level3" maxLength={120} required /></label>
        <label>City<input name="city" defaultValue={user.address?.city} autoComplete="address-level2" maxLength={120} required /></label>
      </div>
      <label>Pincode<input name="pincode" defaultValue={user.address?.pincode} autoComplete="postal-code" maxLength={6} inputMode="numeric" pattern="[0-9]{6}" required /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="button button-dark" disabled={busy}>{busy ? 'Saving…' : `Save address and ${returnToPreviousPage ? 'return to ' + backLabel : 'shop'}`}</button>
    </form>
  </div>
}

export function Shop() {
  const { session } = useSession()
  const [filters, setFilters] = useSearchParams()
  const search = filters.get('search') ?? ''
  const category = filters.get('category') ?? ''
  const [sort, sortTitle] = [...nameSortOptions, ...priceSortOptions].find(([value]) => value === filters.get('sort')) ?? nameSortOptions[0]
  const hasFilters = Boolean(search || category || sort !== 'name-asc')
  const pageValue = Number(filters.get('page'))
  const page = Number.isInteger(pageValue) && pageValue >= 1 && pageValue <= 10_000 ? pageValue : 1
  const [searchInput, setSearchInput] = useState(search)
  const shopPath = filters.size ? `/shop?${filters}` : '/shop'
  function updateFilters({ search: nextSearch = search, category: nextCategory = category, sort: nextSort = sort, page: nextPage = 1 }) {
    const next = new URLSearchParams()
    if (nextSearch) next.set('search', nextSearch)
    if (nextCategory) next.set('category', nextCategory)
    if (nextSort !== 'name-asc') next.set('sort', nextSort)
    if (nextPage > 1) next.set('page', String(nextPage))
    setFilters(next)
  }
  useEffect(() => { setSearchInput(search) }, [search])
  const hasAddress = Boolean(session.user.address?.pincode)
  const pickup = useResource(hasAddress ? '/pickup-points/me' : null)
  const servable = Boolean(pickup.data?.pickupPoint)
  const categories = useResource(servable ? '/categories?limit=100' : null)
  const categoryOptions = [['', 'All categories'], ...(categories.data?.items ?? []).map(item => [item._id, item.name])]
  const categoryTitle = categoryOptions.find(([value]) => value === category)?.[1]
  const selectSort = next => updateFilters({ sort: next })
  const query = new URLSearchParams({ page: String(page), limit: '12', sort, ...(search && { search }), ...(category && { categoryId: category }) })
  const products = useResource(servable ? '/products?' + query : null)
  const batch = useResource(servable ? '/batches/current' : null)

  return <div className="page inner-page shop-page">
    <div className="page-heading"><div><h1>Shop essentials</h1>{!servable && <p className="muted">Find stock at your local pickup point.</p>}</div></div>
    {servable && <Link className="shop-pickup" to="/address" aria-label={`Change pickup address. Current pickup point: ${pickup.data.pickupPoint.name}`}>
      <span className="icon-tile"><span className="pin" aria-hidden="true" /></span>
      <div><span className="muted">Pickup point</span><strong>{pickup.data.pickupPoint.name}</strong></div>
      <span className="shop-pickup-change">Change</span>
    </Link>}
    <Feedback resource={pickup} loading="Checking your pickup point…" />
    {pickup.error && <Link to="/address">Change pickup address</Link>}
    {!hasAddress || (pickup.data && !servable) ? <div className="panel empty">
      <span className="icon-tile"><span className="pin" aria-hidden="true" /></span>
      <h2>{hasAddress ? 'This pincode isn’t served' : 'Find your neighborhood pickup'}</h2>
      <p className="muted">Add an address in a served area to see available products.</p>
      <Link className="button button-dark" to="/address">{hasAddress ? 'Change address' : 'Add address'}</Link>
    </div> : null}
    {servable && <>
      <div className="shop-tools">
        <form className="search" role="search" onSubmit={event => { event.preventDefault(); updateFilters({ search: searchInput.trim() }) }}>
          <label className="visually-hidden" htmlFor="product-search">Search products</label>
          <input id="product-search" type="search" enterKeyHint="search" placeholder="Search products" maxLength={80} value={searchInput} onChange={event => setSearchInput(event.target.value)} />
          <button className="button button-outline" aria-label="Search products"><span className="shop-search-label">Search</span><span className="shop-search-icon" aria-hidden="true" /></button>
        </form>
        <Dropdown label="Sort by" mobileDisplay={category ? 'Sort · Filtered' : 'Sort'} display={category && categoryTitle ? sortTitle + ' · ' + categoryTitle : sortTitle} groups={[
          { title: 'By price', options: priceSortOptions, selected: sort, onSelect: selectSort },
          { title: 'By name', options: nameSortOptions, selected: sort, onSelect: selectSort },
          { title: 'By category', options: categoryOptions, selected: category, onSelect: next => updateFilters({ category: next }) }
        ]} />
      </div>
      {batch.data && <BatchProgress result={batch.data} />}
      <Feedback resource={products} loading="Loading local stock…" />
      {(products.data || hasFilters) && <div className="catalogue-results">
        {products.data && <p role="status">{products.data.total} {products.data.total === 1 ? 'product' : 'products'}{search && <> for “{search}”</>}</p>}
        {hasFilters && <button type="button" className="text-button"
          onClick={() => { setSearchInput(''); updateFilters({ search: '', category: '', sort: 'name-asc' }) }}>Clear filters</button>}
      </div>}
      {products.data?.items.length === 0 && <div className="panel empty"><h2>{search || category ? 'No matching products' : 'Stock will appear here'}</h2>
        <p className="muted">{search || category ? 'Try a different search or category.' : 'This pickup point has no listed products yet.'}</p></div>}
      {Boolean(products.data?.items.length) && <div className="product-grid">
        {products.data.items.map(product => <ProductCard key={product.id} product={product} shopPath={shopPath} />)}
      </div>}
      <Pagination data={products.data} page={page} change={next => updateFilters({ page: next })} />
    </>}
  </div>
}

function ProductCard({ product, shopPath }) {
  const { entries, change } = useCart()
  const { favourites, toggleFavourite } = useContext(FavouritesContext)
  return <article className="product-card">
    <div className="product-card-media">
      <ProductImage key={product.imageUrl} product={product} lazy />
      <button className="card-favourite" type="button" aria-pressed={favourites.has(product.id)}
        aria-label={`Save ${product.name} to Wishlist`} onClick={() => toggleFavourite(product.id)}>
        <HeartIcon />
      </button>
    </div>
    <div className="product-copy">
      <h2><Link to={`/shop/products/${product.id}`} state={{ shopPath }} title={product.name}>{product.name}</Link></h2>
      <span className="product-category" title={product.categoryName}>{product.categoryName}</span>
      <div className="product-card-bottom">
        <div><strong>{money(product.pricePaise)}</strong><small>{product.available ? `${product.available} available` : 'Out of stock'}</small></div>
        <Quantity product={product} quantity={entries.find(entry => entry.id === product.id)?.quantity} change={change} compact />
      </div>
    </div>
  </article>
}

const wishlistPageSize = 30

export function Wishlist() {
  const { session } = useSession()
  const { favourites } = useContext(FavouritesContext)
  const [params, setParams] = useSearchParams()
  const requestedPage = Number(params.get('page'))
  const page = Math.min(Math.max(1, Math.ceil(favourites.size / wishlistPageSize)),
    Number.isInteger(requestedPage) ? Math.max(1, requestedPage) : 1)
  const saved = [...favourites].reverse().slice((page - 1) * wishlistPageSize, page * wishlistPageSize)
  const hasAddress = Boolean(session.user.address?.pincode)
  const pickup = useResource(saved.length && hasAddress ? '/pickup-points/me' : null)
  const servable = Boolean(pickup.data?.pickupPoint)
  const products = useResource(servable ? '/products?' + new URLSearchParams({ limit: String(wishlistPageSize), ids: saved.join(',') }) : null)
  const productsById = new Map(products.data?.items.map(product => [product.id, product]))
  const availableProducts = saved.map(id => productsById.get(id)).filter(Boolean)
  const unavailable = saved.length - availableProducts.length
  const wishlistPath = page === 1 ? '/wishlist' : `/wishlist?page=${page}`

  return <div className="page inner-page">
    <div className="page-heading"><h1>Wishlist</h1><Link className="button button-outline" to="/shop">Continue shopping</Link></div>
    {!saved.length ? <div className="panel empty">
      <span className="icon-tile"><HeartIcon /></span>
      <h2>Your wishlist is empty</h2>
      <p className="muted">Tap the heart on a product to save it here.</p>
    </div> : <>
      <Feedback resource={pickup} loading="Checking your pickup point…" />
      {(!hasAddress || (pickup.data && !servable)) && <div className="panel empty">
        <h2>Choose a pickup area</h2>
        <p className="muted">Save a served address to see local stock for your wishlist.</p>
        <Link className="button button-dark" to="/address" state={{ returnToWishlist: wishlistPath }}>{hasAddress ? 'Change address' : 'Add address'}</Link>
      </div>}
      <Feedback resource={products} loading="Loading saved products…" />
      {products.data && <>
        {unavailable > 0 && <p className="muted">{unavailable} saved {unavailable === 1 ? 'product is' : 'products are'} not listed at this pickup point.</p>}
        {availableProducts.length > 0 && <div className="product-grid">
          {availableProducts.map(product => <ProductCard key={product.id} product={product} shopPath={wishlistPath} />)}
        </div>}
        <Pagination data={{ total: favourites.size, limit: wishlistPageSize }} page={page}
          change={next => setParams(next === 1 ? {} : { page: String(next) })} />
      </>}
    </>}
  </div>
}

function ProductImage({ product, lazy = false }) {
  const [failed, setFailed] = useState(false)
  return <div className="product-image">
    {product.imageUrl && !failed
      ? <img src={product.imageUrl} alt={product.name} loading={lazy ? 'lazy' : undefined} onError={() => setFailed(true)} />
      : <span className="bag-icon" aria-hidden="true" />}
  </div>
}

export function ProductDetail() {
  const { productId } = useParams()
  const { state } = useLocation()
  const { session } = useSession()
  const { entries, change } = useCart()
  const hasAddress = Boolean(session.user.address?.pincode)
  const detail = useResource(hasAddress ? `/products/${encodeURIComponent(productId)}` : null)
  const product = detail.data
  const quantity = entries.find(entry => entry.id === productId)?.quantity

  return <div className="page inner-page">
    <Link className="back-link" to={state?.shopPath ?? '/shop'}>Back to {state?.shopPath?.split('?')[0] === '/wishlist' ? 'wishlist' : 'shop'}</Link>
    {!hasAddress && <div className="panel empty"><h1>Set your pickup area</h1>
      <p className="muted">Add an address to check local stock for this product.</p>
      <Link className="button button-dark" to="/address" state={{ returnToProduct: `/shop/products/${productId}` }}>Add address</Link>
    </div>}
    <Feedback resource={detail} loading="Checking local stock…" />
    {detail.error && <Link to="/address">Change pickup address</Link>}
    {product && <article className="panel product-detail">
      <ProductImage key={product.imageUrl} product={product} />
      <div className="stack product-detail-copy">
        <span className="muted product-category">{product.categoryName}</span>
        <h1>{product.name}</h1>
        {product.description && <p className="product-description">{product.description}</p>}
        <div className="product-meta"><strong>{money(product.pricePaise)}</strong><span className="muted">
          {product.available ? `${product.available} available at your warehouse` : 'Out of stock at your warehouse'}
        </span></div>
        <Quantity product={product} quantity={quantity} change={change} />
        {quantity > 0 && <Link to="/cart">View basket</Link>}
      </div>
    </article>}
  </div>
}

function BatchProgress({ result }) {
  const metric = result.thresholdConfig?.metric
  const target = result.thresholdConfig?.value
  const points = result.batch
  const progress = (metric === 'VALUE_PAISE' ? points?.totalPaise : points?.customerCount) ?? 0
  if (!target) return null
  const units = 'customers'
  return <aside className="batch-progress">
    <div><strong>Next pickup batch</strong><span>{metric === 'VALUE_PAISE' ? `${money(progress)} of ${money(target)}` : `${progress} of ${target} ${units}`}</span></div>
    <progress aria-label="Progress toward the next pickup batch" value={Math.min(progress, target)} max={target} />
  </aside>
}

function Pagination({ data, page, change }) {
  if (!data || data.total <= data.limit) return null
  const pages = Math.ceil(data.total / data.limit)
  return <nav className="pagination" aria-label="Pages">
    <button className="button button-outline" disabled={page === 1} onClick={() => change(page - 1)}>Previous</button>
    <span>Page {page} of {pages}</span>
    <button className="button button-outline" disabled={page >= pages} onClick={() => change(page + 1)}>Next</button>
  </nav>
}

export function Cart() {
  const { entries, change, clear } = useCart()
  const { api, session } = useSession()
  const navigate = useNavigate()
  const reorder = useLocation().state?.reorder
  const address = session.user.address
  const pickup = useResource(address ? '/pickup-points/me' : null)
  const pickupPoint = pickup.data?.pickupPoint
  const history = useResource('/orders/my?limit=10')
  const wallet = useResource('/wallet')
  const productIds = entries.map(entry => entry.id).sort().join(',')
  const stock = useResource(pickup.data?.pickupPoint && productIds ? '/products?limit=30&ids=' + encodeURIComponent(productIds) : null)
  const stockById = new Map(stock.data?.items.map(product => [product.id, product]))
  const basket = entries.map(entry => stock.data ? { ...entry, available: 0, ...stockById.get(entry.id) } : entry)
  const shortStock = stock.data && basket.some(entry => entry.quantity > entry.available)
  const pending = history.data?.items.find(order => order.paymentStatus === 'PENDING')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [useWallet, setUseWallet] = useState(false)
  const checkout = useRef(null)
  const subtotal = basket.reduce((total, entry) => total + entry.pricePaise * entry.quantity, 0)
  const units = basket.reduce((total, entry) => total + entry.quantity, 0)
  const feeCap = pickup.data?.pickupPoint?.deliveryFeeCapPaise
  const estimateKnown = Boolean(stock.data && Number.isFinite(feeCap) && (!useWallet || wallet.data))
  const estimatedWallet = estimateKnown && useWallet ? Math.min(wallet.data.balancePaise, subtotal + feeCap) : 0
  const estimatedDue = estimateKnown ? subtotal + feeCap - estimatedWallet : null
  async function reserve() {
    setBusy(true); setError('')
    const items = entries.map(entry => ({ productId: entry.id, quantity: entry.quantity }))
    const signature = JSON.stringify({ items, useWallet })
    if (checkout.current?.signature !== signature) checkout.current = { signature, checkoutKey: crypto.randomUUID() }
    try {
      const order = await api('/orders', { method: 'POST', body: { checkoutKey: checkout.current.checkoutKey, items, useWallet } })
      clear()
      navigate('/orders/' + order._id)
    } catch (failure) { setError(failure.message); history.reload() }
    finally { setBusy(false) }
  }
  return <div className="page inner-page">
    <div className="page-heading"><div><h1>Your basket</h1><p className="muted">Review your items before you reserve stock.</p></div><Link className="button button-outline" to="/shop">Continue shopping</Link></div>
    <section className="panel basket-address large-screen-only" aria-labelledby="basket-address-heading">
      <div>
        <h2 id="basket-address-heading">Address for pickup matching</h2>
        {address ? <>
          <p>{[address.line, address.area, address.city].filter(Boolean).join(', ')}</p>
          <p>PIN code {address.pincode}</p>
        </> : <p className="muted">Add your address to find a nearby pickup point.</p>}
      </div>
      <Link className="button button-outline" to="/address" state={{ returnToBasket: true }}>
        {address ? 'Change address' : 'Add address'}
      </Link>
    </section>
    {reorder && entries.length > 0 && <p className="notice" role="status">Reorder items copied at current prices.{reorder.skipped.length > 0 && <> Could not add {reorder.skipped.join(', ')}.</>}</p>}
    {pending && <div className="notice banner"><span>You already have an unpaid reservation.</span><Link to={'/orders/' + pending._id}>Open reservation</Link></div>}
    {!entries.length ? <div className="panel empty"><span className="icon-tile"><span className="bag-icon" aria-hidden="true" /></span><h2>Your basket is empty</h2><Link className="button button-dark" to="/shop">Shop essentials</Link></div>
      : <>
        <a className="basket-review-link" href="#basket-summary">
          <span><small>Items subtotal</small><strong className="checkout-amount">{money(subtotal)}</strong></span>
          <span><small>{units} {units === 1 ? 'item' : 'items'}</small><span>Review checkout <span aria-hidden="true">↓</span></span></span>
        </a>
        <div className="two-column basket-layout"><ul className="panel item-list basket-list">
        {basket.map(entry => <li key={entry.id}>
          <div className="basket-item"><div className="basket-thumbnail" aria-hidden="true"><ProductImage product={entry} key={entry.imageUrl} lazy /></div>
            <div><strong>{entry.name}</strong><span className="muted">{money(entry.pricePaise)} each</span>
              {stock.data && entry.quantity > entry.available && <span className="error">{entry.available ? `Only ${entry.available} available` : 'Out of stock'}</span>}</div>
          </div>
          <div className="basket-item-controls"><Quantity product={entry} quantity={entry.quantity} change={change} /><strong>{money(entry.pricePaise * entry.quantity)}</strong></div>
        </li>)}
      </ul><aside className="panel summary basket-summary" id="basket-summary" tabIndex={-1}>
        <h2>Basket summary</h2>
        <dl>
          <div><dt>Items subtotal</dt><dd>{money(subtotal)}</dd></div>
          <div><dt>Estimated delivery fee</dt><dd>{Number.isFinite(feeCap) ? `Up to ${money(feeCap)}` : 'Shown after reservation'}</dd></div>
          <div><dt>Estimated wallet credit</dt><dd>{useWallet && !estimateKnown ? 'Shown after reservation' : estimatedWallet ? '−' + money(estimatedWallet) : 'Not applied'}</dd></div>
          <div><dt>Pickup point</dt><dd>{pickupPoint ? <>
            {pickupPoint.name}{pickupPoint.address && <small className="pickup-address large-screen-only">{pickupPoint.address}</small>}
          </> : <><span className="small-screen-only">Checking…</span><span className="large-screen-only">{pickup.loading ? 'Checking…' : 'Unavailable'}</span></>}</dd></div>
        </dl>
        <Feedback resource={wallet} loading="Checking wallet balance…" />
        {wallet.data && <label className="wallet-choice">
          <input type="checkbox" checked={useWallet} disabled={busy} onChange={event => setUseWallet(event.target.checked)} />
          <span>Use wallet credit <small className="muted">({money(wallet.data.balancePaise)} available)</small></span>
        </label>}
        <p className="muted field-note">The delivery fee can be lower if you’ve already paid it for this batch. You’ll review the exact total before paying.</p>
        <Feedback resource={pickup} />
        {pickup.data?.pickupPoint && <Feedback resource={stock} loading="Checking available stock…" />}
        {pickup.data && !pickupPoint && <>
          <p className="error large-screen-only">Change your address to a served PIN code to place this order.</p>
          <Link className="small-screen-only" to="/address">Choose a served address</Link>
        </>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="checkout-next">
          <div><span>Estimated amount due</span><strong className="checkout-amount">{estimatedDue === null ? 'Shown after reservation' : `Up to ${money(estimatedDue)}`}</strong></div>
          <button className="button button-dark" onClick={reserve} disabled={busy || Boolean(pending) || !stock.data || shortStock}>{busy ? 'Reserving…' : 'Reserve stock'}</button>
        </div>
      </aside></div></>}
  </div>
}

function orderStatus(order) {
  if (order.fulfilmentStatus === 'CANCELLED') return 'Cancelled'
  if (order.paymentStatus === 'PENDING') return 'Awaiting payment'
  if (order.paymentStatus === 'EXPIRED') return 'Reservation expired'
  if (order.paymentStatus === 'FAILED') return 'Payment failed'
  if (order.isHeld) return 'Pickup on hold'
  return {
    IN_OPEN_BATCH: 'Waiting for batch', PREPARING: 'Being packed', READY_FOR_DISPATCH: 'Packed',
    DISPATCHED: 'On the way to pickup', AT_PICKUP_POINT: 'Ready for pickup', COLLECTED: 'Collected',
    DELIVERED: 'Collected', NO_SHOW: 'Pickup missed', RETURNED_TO_WAREHOUSE: 'Returned to warehouse', EXCEPTION: 'Pickup issue'
  }[order.fulfilmentStatus] ?? label(order.paymentStatus)
}

export function OrderList() {
  const [page, setPage] = useState(1)
  const [held, setHeld] = useState(false)
  const orders = useResource(`/orders/my?limit=10&page=${page}${held ? '&held=true' : ''}`)
  const { data } = orders
  useEffect(() => {
    if (data && page > 1 && (page - 1) * data.limit >= data.total) setPage(Math.max(1, Math.ceil(data.total / data.limit)))
  }, [data, page])
  return <div className="page inner-page"><div className="page-heading"><div><h1>My orders</h1><p className="muted">Check payment and pickup status.</p></div><Link className="button button-outline" to="/shop">Shop essentials</Link></div>
    <div className="filter-buttons" role="group" aria-label="Filter orders">
      <button type="button" className="button button-outline" aria-pressed={!held} onClick={() => { if (held) { setHeld(false); setPage(1) } }}>All orders</button>
      <button type="button" className="button button-outline" aria-pressed={held} onClick={() => { if (!held) { setHeld(true); setPage(1) } }}>Held orders</button>
    </div>
    <Feedback resource={orders} loading="Loading your orders…" />
    {orders.data?.items.length === 0 && <div className="panel empty"><h2>{held ? 'No held orders' : 'No orders yet'}</h2>{!held && <Link className="button button-dark" to="/shop">Start shopping</Link>}</div>}
    {Boolean(orders.data?.items.length) && <ul className="panel item-list order-list">
      {orders.data.items.map(order => <li key={order._id}><div className="order-list-heading">
        <div><Link to={'/orders/' + order._id}>Order #{order._id.slice(-6).toUpperCase()}</Link><span className="muted">{dateTime(order.createdAt)}</span></div>
        <span className={`status-pill ${['AT_PICKUP_POINT', 'COLLECTED', 'DELIVERED'].includes(order.fulfilmentStatus) ? 'status-paid' : ''}`}>{orderStatus(order)}</span>
        </div>
        <strong>{money(order.subtotalPaise + order.deliveryFeePaise)}</strong>
        {order.paymentStatus === 'PENDING' && <Link className="button button-dark" to={`/orders/${order._id}#order-payment`}>{order.gatewayPaise ? 'Pay now' : 'Confirm order'}</Link>}
        {order.paymentStatus === 'PAID' && !order.isHeld && ['DISPATCHED', 'AT_PICKUP_POINT'].includes(order.fulfilmentStatus) &&
          <Link className="button button-dark" to={`/orders/${order._id}#order-pickup`}>Show pickup code</Link>}
        {order.paymentStatus !== 'PENDING' && order.items.length > 0 && <Reorder orderId={order._id} />}
      </li>)}
    </ul>}
    <Pagination data={orders.data} page={page} change={setPage} />
  </div>
}

function Reorder({ orderId }) {
  const { api } = useSession()
  const { entries, replace } = useCart()
  const navigate = useNavigate()
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  return <div className="order-reorder stack">
    {!preview && <button type="button" className="button button-outline" disabled={busy} onClick={async () => {
      setBusy(true); setError('')
      try { setPreview(await api(`/orders/${orderId}/reorder`, { method: 'POST' })) }
      catch (failure) { setError(failure.message) }
      finally { setBusy(false) }
    }}>{busy ? 'Checking stock…' : 'Reorder'}</button>}
    {preview && <div className="stack">
      <div role="status">
        <p>{preview.items.length ? `${preview.items.length} ${preview.items.length === 1 ? 'product is' : 'products are'} available at current prices.` : 'None of the items from this order are available in the requested quantities.'}</p>
        {preview.skipped.length > 0 && <p>Could not add {preview.skipped.join(', ')}.</p>}
        {preview.items.length > 0 && entries.length > 0 && <p>This will replace the items already in your basket.</p>}
      </div>
      <div className="order-actions">
        {preview.items.length > 0 && <button type="button" className="button button-dark" onClick={() => {
          replace(preview.items.map(({ productId, ...item }) => ({ ...item, id: productId })))
          navigate('/cart', { state: { reorder: { skipped: preview.skipped } } })
        }}>{entries.length ? 'Replace basket and review' : 'Review basket'}</button>}
        <button type="button" className="button button-outline" onClick={() => setPreview(null)}>{preview.items.length ? 'Keep basket as is' : 'Close'}</button>
      </div>
    </div>}
    {error && <p role="alert" className="error">{error}</p>}
  </div>
}

const walletLabels = {
  CHECKOUT_DEBIT: 'Credit used for an order',
  CHECKOUT_RELEASE: 'Reserved credit returned',
  DELIVERY_FEE_ADJUSTMENT: 'Delivery fee adjustment',
  WALLET_CREDIT: 'Credit added'
}

export function Wallet() {
  const [transactionPage, setTransactionPage] = useState(1)
  const [settlementPage, setSettlementPage] = useState(1)
  const balance = useResource('/wallet')
  const transactions = useResource(`/wallet/transactions?limit=10&page=${transactionPage}`)
  const settlements = useResource(`/settlements/my?limit=5&page=${settlementPage}`)

  return <div className="page inner-page">
    <div className="page-heading"><h1>Wallet</h1><Link className="button button-outline" to="/shop">Shop essentials</Link></div>
    <section className="panel wallet-balance" aria-labelledby="wallet-balance-heading">
      <h2 id="wallet-balance-heading">Available credit</h2>
      <Feedback resource={balance} loading="Loading balance…" />
      {balance.data && <strong>{money(balance.data.balancePaise)}</strong>}
      <p className="muted">Choose whether to use this credit at checkout.</p>
    </section>
    <div className="two-column wallet-grid">
      <section className="panel wallet-panel" aria-labelledby="wallet-activity-heading">
        <h2 id="wallet-activity-heading">Wallet activity</h2>
        <Feedback resource={transactions} loading="Loading wallet activity…" />
        {transactions.data?.items.length === 0 && <p className="muted">No wallet activity yet.</p>}
        {Boolean(transactions.data?.items.length) && <ul className="item-list wallet-list">
          {transactions.data.items.map(entry => <li key={entry._id}>
            <div><strong>{walletLabels[entry.type] ?? label(entry.type)}</strong><small className="muted">{dateTime(entry.createdAt)}</small>
              {entry.orderId && <OrderReference id={entry.orderId} />}</div>
            <strong className="wallet-amount">{entry.amountPaise > 0 ? '+' : ''}{money(entry.amountPaise)}</strong>
          </li>)}
        </ul>}
        <Pagination data={transactions.data} page={transactionPage} change={setTransactionPage} />
      </section>
      <section className="panel wallet-panel" aria-labelledby="wallet-fees-heading">
        <h2 id="wallet-fees-heading">Delivery fee breakdowns</h2>
        <Feedback resource={settlements} loading="Loading delivery fees…" />
        {settlements.data?.items.length === 0 && <p className="muted">The breakdown appears once your pickup trip is settled.</p>}
        {Boolean(settlements.data?.items.length) && <ul className="item-list wallet-list wallet-settlements">
          {settlements.data.items.map(settlement => <li key={settlement._id}>
            <div><strong>{dateTime(settlement.createdAt)}</strong>
              <div className="wallet-order-links">{settlement.orderIds.map(id => <OrderReference key={id} id={id} />)}</div></div>
            <dl>
              <div><dt>Delivery fee paid</dt><dd>{money(settlement.paidFeePaise)}</dd></div>
              <div><dt>Your share of the trip cost</dt><dd>{money(settlement.chargedSharePaise)}</dd></div>
              <div><dt>Returned to your wallet</dt><dd>{money(settlement.walletCreditPaise)}</dd></div>
              {Number.isInteger(settlement.savingsPaise) && <div><dt>Actual savings vs. standard delivery</dt><dd>{money(settlement.savingsPaise)}</dd></div>}
            </dl>
            <SettlementDispute settlement={settlement} reload={reloadSettlements} />
          </li>)}
        </ul>}
        <Pagination data={settlements.data} page={settlementPage} change={setSettlementPage} />
      </section>
    </div>
  </div>
}

function SettlementDispute({ settlement, reload }) {
  const { api } = useSession()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [submitted, setSubmitted] = useState(null)
  const dispute = settlement.dispute ?? submitted

  if (dispute) return <div className="settlement-dispute">
    <strong>Fee dispute · {label(dispute.status)}</strong>
    <p className="case-text">{dispute.message}</p>
    {dispute.resolution && <div><strong>Admin response</strong><p className="case-text">{dispute.resolution}</p></div>}
  </div>

  return <div className="settlement-dispute">
    <button type="button" className="text-button" aria-expanded={open} disabled={busy}
      onClick={() => { setOpen(!open); setError('') }}>{open ? 'Cancel dispute' : 'Dispute this fee'}</button>
    {open && <form className="stack" onSubmit={async event => {
      event.preventDefault()
      const message = new FormData(event.currentTarget).get('message').trim()
      if (!message) { setError('Describe the issue with this fee.'); return }
      setBusy(true); setError('')
      try {
        setSubmitted(await api('/disputes', { method: 'POST', body: { settlementId: settlement._id, message } }))
        reload()
      } catch (failure) { setError(failure.message); if (failure.status === 409) reload() }
      finally { setBusy(false) }
    }}>
      <label>Describe the issue<textarea name="message" rows={3} maxLength={1000} required /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="button button-dark" disabled={busy}>{busy ? 'Submitting…' : 'Submit dispute'}</button>
    </form>}
  </div>
}

function OrderReference({ id }) {
  return <Link to={'/orders/' + id}>Order #{id.slice(-6).toUpperCase()}</Link>
}

const notificationTitles = {
  BATCH_READY_FOR_TRIP: 'A packed batch is ready to plan',
  DRIVER_TRIP_ASSIGNED: 'A pickup trip was assigned to you',
  PICKUP_ARRIVED: 'Your driver has arrived at the pickup point',
  ORDER_COLLECTED: 'Your pickup was confirmed',
  EXPENSE_SUBMITTED: 'A trip expense is ready for review',
  EXPENSE_APPROVED: 'Your trip expense was approved',
  EXPENSE_REJECTED: 'Your trip expense was rejected',
  BATCH_LOCKED: 'A batch is ready for preparation',
  DRIVER_TRIP_DISPATCHED: 'Your assigned trip was dispatched',
  ORDER_PAID: 'Payment confirmed',
  ORDER_DISPATCHED: 'Your order is on its way to the pickup point',
  ORDER_ITEM_REFUNDED: 'An unavailable item was refunded',
  ORDER_CANCELLED: 'An order was cancelled',
  ORDER_NO_SHOW: 'The pickup window closed',
  ORDER_RETURNED_TO_WAREHOUSE: 'An order was returned to the warehouse',
  BATCH_MAX_WAIT: 'A batch reached its maximum wait time',
  RESERVATION_EXPIRED: 'A stock reservation expired',
  PAYMENT_REFUND_REQUESTED: 'A payment refund was requested',
  TRIP_SETTLED: 'Your final delivery fee is ready',
  DISPUTE_IN_REVIEW: 'Your delivery fee dispute is under review',
  DISPUTE_RESOLVED: 'Your delivery fee dispute was resolved',
  DISPUTE_REJECTED: 'Your delivery fee dispute was rejected'
}

function notificationLink(item, role) {
  if (item.batchId && ['ADMIN', 'WAREHOUSE_MANAGER'].includes(role)) {
    return [`/operations/batches${item.batchId ? `?batch=${item.batchId}` : ''}`, 'View batch']
  }
  if (item.tripId && ['ADMIN', 'DELIVERY'].includes(role)) {
    return [`/operations/trips${item.tripId ? `?trip=${item.tripId}` : ''}`, 'View trip']
  }
  if (role !== 'CUSTOMER') return ['/operations', 'View operations']
  return item.type === 'TRIP_SETTLED' || item.type.startsWith('DISPUTE_') ? ['/wallet', 'View delivery fees'] : ['/orders', 'View orders']
}

export function NotificationPopup() {
  const { session, notifications, dismissNotification } = useSession()
  const notice = notifications[0]
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => dismissNotification(notice.id), 12_000)
    return () => clearTimeout(timer)
  }, [notice, dismissNotification])
  const [path, text] = notice && session ? notificationLink(notice, session.user.role) : []
  return <aside className="notification-popup" aria-label="Live notifications">
    <div role="status">{path && <strong>{notificationTitles[notice.type] ?? label(notice.type)}</strong>}</div>
    {path && <div className="popup-actions">
      <Link to={path} onClick={() => dismissNotification(notice.id)}>{text}</Link>
      <button type="button" className="text-button" onClick={() => dismissNotification(notice.id)}>Dismiss</button>
    </div>}
  </aside>
}

export function Notifications() {
  const { api, session } = useSession()
  const [page, setPage] = useState(1)
  const [unread, setUnread] = useState(false)
  const [pending, setPending] = useState(null)
  const [error, setError] = useState('')
  const notifications = useResource(`/notifications?limit=10&page=${page}&unread=${unread}`)
  const { data, reload } = notifications

  useEffect(() => {
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [reload])
  useEffect(() => {
    if (data) {
      const lastPage = Math.max(1, Math.ceil(data.total / data.limit))
      if (page > lastPage) setPage(lastPage)
    }
  }, [data, page])

  async function markRead(id) {
    setPending(id)
    setError('')
    try {
      if (id === 'all') await api('/notifications/read-all', { method: 'POST' })
      else await api(`/notifications/${id}/read`, { method: 'PATCH' })
      reload()
    } catch (failure) { setError(failure.message) }
    finally { setPending(null) }
  }

  return <div className="page inner-page notifications-page">
    <div className="page-heading"><h1>Notifications</h1></div>
    <section className="panel" aria-label="Notifications inbox">
      <div className="filter-buttons" role="group" aria-label="Show notifications">
        {[[false, 'All'], [true, 'Unread']].map(([value, title]) => <button key={title} type="button"
          className="button button-outline" aria-pressed={unread === value}
          onClick={() => { if (unread !== value) { setUnread(value); setPage(1); setError('') } }}>{title}</button>)}
      </div>
      {data?.total > 0 && <button type="button" className="button button-outline" disabled={Boolean(pending)}
        onClick={() => markRead('all')}>{pending === 'all' ? 'Saving…' : 'Mark all as read'}</button>}
      <Feedback resource={notifications} loading="Loading notifications…" />
      {error && <p className="error" role="alert">{error}</p>}
      {data?.items.length === 0 && <p className="muted">{unread ? 'You’re caught up.' : 'No notifications yet.'}</p>}
      {Boolean(data?.items.length) && <ul className="item-list notification-list">
        {data.items.map(item => {
          const [path, text] = notificationLink(item, session.user.role)
          return <li key={item._id}>
          <div>
            <strong>{notificationTitles[item.type] ?? label(item.type)}</strong>
            <small className="muted">{dateTime(item.createdAt)} · {item.readAt ? 'Read' : 'Unread'}</small>
            <Link to={path}>{text}</Link>
          </div>
          {!item.readAt && <button className="button button-outline" disabled={Boolean(pending)}
            onClick={() => markRead(item._id)}>{pending === item._id ? 'Saving…' : 'Mark as read'}</button>}
        </li>})}
      </ul>}
      <Pagination data={data} page={page} change={setPage} />
    </section>
  </div>
}

export function OrderDetail() {
  const { orderId } = useParams()
  const { hash } = useLocation()
  const { api } = useSession()
  const detail = useResource('/orders/' + orderId)
  const order = detail.data
  const hasOrder = Boolean(order)
  const pendingPayment = order?.paymentStatus === 'PENDING'
  const remaining = useRemainingSeconds(pendingPayment ? order.expiresAt : null, order?.serverNow)
  const reload = detail.reload
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [cancelOrderId, setCancelOrderId] = useState(null)
  const watchCancellation = order?.paymentStatus === 'PAID' && (order.isHeld || order.fulfilmentStatus === 'IN_OPEN_BATCH')
  useEffect(() => {
    if (hasOrder && ['#order-payment', '#order-pickup'].includes(hash)) {
      document.getElementById(hash.slice(1))?.focus()
    }
  }, [hasOrder, hash, orderId])
  useEffect(() => {
    if (watchCancellation) {
      const timer = setInterval(reload, 30_000)
      return () => clearInterval(timer)
    }
  }, [watchCancellation, reload])
  useEffect(() => {
    if (order?.paymentStatus !== 'PENDING') return
    const timer = setInterval(reload, 5000)
    return () => clearInterval(timer)
  }, [order?.paymentStatus, reload])

  async function action(fn) {
    setBusy(true); setError(''); setNote('')
    try { await fn() }
    catch (failure) { setError(failure.message) }
    finally { setBusy(false); reload() }
  }

  return <div className="page inner-page"><Link className="back-link" to="/orders">All orders</Link>
    <div className="page-heading"><div><h1>Order #{orderId.slice(-6).toUpperCase()}</h1>{order && <p className="muted">{dateTime(order.createdAt)}</p>}</div>
      {order && <span className={`status-pill ${['AT_PICKUP_POINT', 'COLLECTED', 'DELIVERED'].includes(order.fulfilmentStatus) ? 'status-paid' : ''}`}>{orderStatus(order)}</span>}</div>
    <Feedback resource={detail} loading="Loading order details…" />
    {pendingPayment && <div className="reservation-notice">
      {remaining !== 0 && <div className="reservation-price"><span>Amount due now</span><strong className="checkout-amount">{money(order.gatewayPaise)}</strong></div>}
      <div className="reservation-timer" role="timer" aria-label="Reservation time remaining">
        <span>{remaining === 0 ? 'Reservation expired' : 'Time left to complete payment'}</span>
        {remaining > 0 && <strong>{clockTime(remaining)}</strong>}
      </div>
      {remaining > 0 && <a className="button button-dark order-payment-link" href="#order-payment">{order.gatewayPaise ? 'Pay now' : 'Confirm order'}</a>}
    </div>}
    {order && <div className="two-column">
      <div className="stack">
        <article className="panel order-pickup" id="order-pickup" tabIndex={-1}><h2>{order.fulfilmentStatus === 'AT_PICKUP_POINT' ? 'Ready for pickup' : 'Pickup'}</h2>
          <p><strong>{order.pickupPoint?.name ?? 'Assigned pickup point'}</strong>{order.pickupPoint?.address && <><br />{order.pickupPoint.address}</>}</p>
          {order.isHeld && <p className="notice">Your pickup is on hold. Check again for updates.</p>}
          {order.pickup?.plannedAt && <p>Planned pickup {dateTime(order.pickup.plannedAt)}</p>}
          {order.pickupCode && <div className="order-pickup-code"><strong>Pickup code</strong><code>{order.pickupCode}</code>
            <p>Show this code at pickup. Orders with the same code can be collected together.</p>
          </div>}
        </article>
        <ul className="panel item-list">{order.items.map(item => <li key={item.productId}><div><strong>{item.name}</strong><span className="muted">Quantity {item.quantity}</span></div><strong>{money(item.pricePaise * item.quantity)}</strong></li>)}</ul>
        {order.paymentStatus !== 'PENDING' && order.items.length > 0 && <Reorder key={orderId} orderId={orderId} />}
      </div>
      <aside className="panel summary" id="order-payment" tabIndex={-1}><h2>Payment summary</h2>
        <dl><div><dt>Items subtotal</dt><dd>{money(order.subtotalPaise)}</dd></div>
          <div><dt>{pendingPayment ? 'Reserved delivery fee' : 'Delivery fee'}</dt><dd>{money(order.deliveryFeePaise)}</dd></div>
          <div><dt>Wallet credit applied</dt><dd>{order.walletPaise ? '−' + money(order.walletPaise) : money(0)}</dd></div>
          <div className="summary-total"><dt>{order.paymentStatus === 'PAID' ? order.gatewayPaise ? 'Paid through Razorpay' : 'Paid from wallet' : 'Due at checkout'}</dt>
            <dd>{money(order.paymentStatus === 'PAID' && !order.gatewayPaise ? order.walletPaise : order.gatewayPaise)}</dd></div>
        </dl>
        {order.refundStatus !== 'NONE' && <p className="notice">Refund status · {label(order.refundStatus)}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {note && order.paymentStatus === 'PENDING' && <p className="notice" role="status">{note}</p>}
        {order.fulfilmentStatus === 'CANCELLED' && <p className="notice" role="status">Your order was cancelled.</p>}
        {order.paymentStatus === 'PAID' && order.fulfilmentStatus !== 'CANCELLED' && <p className="notice" role="status">{['COLLECTED', 'DELIVERED'].includes(order.fulfilmentStatus)
          ? 'Your order was collected.' : 'Payment confirmed. Track your pickup here.'}</p>}
        {order.fulfilmentStatus === 'DELIVERED' && <Link to="/wallet">View wallet and delivery fees</Link>}
        {order.cancellation && <div className="order-cancellation stack">
          {cancelOrderId === orderId ? <>
            <p>Cancel this order? {order.cancellation.mayKeepDeliveryFee
              ? 'If this is your last active order in the batch, the delivery fee may be kept.'
              : 'There is no cancellation fee for this order.'}</p>
            <div className="order-actions">
              <button type="button" className="button button-dark" disabled={busy} onClick={() => action(async () => {
                await api(`/orders/${orderId}/cancel`, { method: 'POST' })
                setCancelOrderId(null)
              })}>{busy ? 'Cancelling…' : 'Confirm cancellation'}</button>
              <button type="button" className="button button-outline" disabled={busy} onClick={() => setCancelOrderId(null)}>Keep order</button>
            </div>
          </> : <button type="button" className="button button-outline" disabled={busy} onClick={() => setCancelOrderId(orderId)}>Cancel order</button>}
        </div>}
        {order.paymentStatus === 'PENDING' && <div className="stack">
          <p className="muted">Stock reserved until {dateTime(order.expiresAt)}.</p>
          <button className="button button-dark" disabled={busy || remaining === null || remaining === 0} onClick={() => action(async () => {
            const data = await api('/payments/create', { method: 'POST', body: { orderId } })
            if (!data.checkout) return
            if (!data.checkout.key.startsWith('rzp_test_')) throw new Error('Expected a Razorpay Test Mode checkout.')
            const Razorpay = await loadRazorpay()
            const form = new Razorpay({
              ...data.checkout, name: 'Baskit',
              handler: () => { setNote('Checkout completed. Waiting for payment confirmation.'); reload() },
              modal: { ondismiss: reload }
            })
            form.on('payment.failed', () => setError('The test payment failed. Try checkout again.'))
            form.open()
          })}>{busy ? 'Please wait…' : order.gatewayPaise ? `Pay ${money(order.gatewayPaise)}` : 'Confirm order'}</button>
          {order.gatewayPaise > 0 && <p className="muted field-note">Razorpay test checkout</p>}
          <button className="button button-outline" disabled={busy} onClick={reload}>Check payment status</button>
          <button className="text-button" disabled={busy} onClick={() => action(() => api('/orders/' + orderId + '/cancel', { method: 'POST' }))}>Cancel reservation</button>
        </div>}
      </aside>
    </div>}
  </div>
}
