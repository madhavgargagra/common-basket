import React, { useEffect, useId, useRef, useState } from 'react'

export function Dropdown({ label, display, groups, disabled, name, mobileDisplay }) {
  const id = useId()
  const root = useRef(null)
  const trigger = useRef(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    function dismiss(event) {
      if (!root.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [open])

  function close() {
    trigger.current.focus()
    setOpen(false)
  }

  return <div className="dropdown" ref={root}
    onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}
    onKeyDown={event => {
      if (event.key === 'Escape' && open) {
        event.preventDefault()
        close()
      }
      if (!open || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      const options = [...event.currentTarget.querySelectorAll('.dropdown-option')]
      if (!options.length) return
      event.preventDefault()
      const current = options.indexOf(event.target)
      const last = options.length - 1
      const next = { ArrowDown: Math.min(last, current + 1), ArrowUp: current < 0 ? last : Math.max(0, current - 1), Home: 0, End: last }
      options[next[event.key]].focus()
    }}>
    <span className="dropdown-label" id={id + '-label'}>{label}</span>
    <button type="button" ref={trigger} className="dropdown-trigger" data-dropdown-name={name}
      aria-labelledby={id + '-label ' + id + '-value'} aria-expanded={open} aria-controls={open ? id + '-panel' : undefined}
      disabled={disabled} onClick={() => setOpen(previous => !previous)}>
      <span id={id + '-value'} className={mobileDisplay ? 'dropdown-wide-text' : undefined}>{display}</span>
      {mobileDisplay && <span className="dropdown-mobile-text" aria-hidden="true">{mobileDisplay}</span>}
    </button>
    {open && <div id={id + '-panel'} className="dropdown-panel">
      {groups.map(({ title, options, selected, onSelect }, index) => <div className="dropdown-group" key={title ?? index}
        role={title ? 'group' : undefined} aria-labelledby={title ? id + '-group-' + index : undefined}>
        {title && <div className="dropdown-group-title" id={id + '-group-' + index}>{title}</div>}
        {options.map(([value, text]) => <button type="button" className="dropdown-option" key={value}
          aria-pressed={value === selected} onClick={() => { close(); onSelect(value) }}>
          <span>{text}</span>
        </button>)}
      </div>)}
    </div>}
  </div>
}

export function FormDropdown({ label, name, options, placeholder, value, defaultValue = '', onChange, disabled }) {
  const field = useRef(null)
  const [selection, setSelection] = useState(defaultValue)
  const current = value ?? selection
  const match = options.find(([option]) => option === current)

  useEffect(() => {
    if (value === undefined && selection && !match) setSelection('')
  }, [match, selection, value])

  useEffect(() => {
    const form = field.current?.form
    if (!form || value !== undefined) return
    const reset = () => setSelection(defaultValue)
    form.addEventListener('reset', reset)
    return () => form.removeEventListener('reset', reset)
  }, [defaultValue, value])

  return <>
    {name && <input ref={field} type="hidden" name={name} value={match?.[0] ?? ''} disabled={disabled} />}
    <Dropdown label={label} name={name} display={match?.[1] ?? placeholder} disabled={disabled} groups={[{
      options: placeholder ? [['', placeholder], ...options] : options,
      selected: match?.[0] ?? '',
      onSelect: next => {
        if (value === undefined) setSelection(next)
        onChange?.(next)
      }
    }]} />
  </>
}
