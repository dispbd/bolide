import type { ShapeRow } from '@bolide/data'
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import { addTodo, createList, joinList, leaveList, myLists, myTodos, removeTodo, renameTodo, toggleTodo } from '../shared/schema.ts'
import { createClientStatus, createMutation, createShape } from './db.ts'

const byCreation = <T extends { createdAt: string }>(rows: readonly T[]) => [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt))

export function App() {
  const lists = createShape(myLists)
  const todos = createShape(myTodos)
  const sync = createClientStatus()
  const create = createMutation(createList)
  const join = createMutation(joinList)
  const [selected, setSelected] = createSignal<string>()
  const [newList, setNewList] = createSignal('')
  const sorted = createMemo(() => byCreation(lists.rows()))
  const current = createMemo(() => sorted().find((l) => l.id === selected()) ?? sorted()[0])

  // A share link (?join=<list id>) adds this browser's user to the list; the list arrives once the server agrees.
  let started = false
  createEffect(
    () => ({ status: lists.status(), empty: !lists.rows().length }),
    ({ status, empty }) => {
      if (started || status !== 'ready') return
      started = true
      const listId = new URLSearchParams(location.search).get('join')
      if (listId) {
        history.replaceState(null, '', location.pathname)
        join.mutate({ listId })
        setSelected(listId)
      } else if (empty) create.mutate({ id: crypto.randomUUID(), name: 'My todos' })
    },
  )

  const addList = (e: SubmitEvent) => {
    e.preventDefault()
    const id = crypto.randomUUID()
    create.mutate({ id, name: newList() })
    setNewList('')
    setSelected(id)
  }

  return (
    <main>
      <h1>Todos</h1>
      <Show when={lists.status() !== 'loading'} fallback={<p class="muted">Loading…</p>}>
        <nav class="lists">
          <For each={sorted()} keyed={(l) => l.id}>
            {(l) => (
              <button class={{ current: l().id === current()?.id }} onClick={() => setSelected(l().id)}>
                {l().name}
              </button>
            )}
          </For>
          <form class="new-list" onSubmit={addList}>
            <input value={newList()} onInput={(e) => setNewList(e.currentTarget.value)} placeholder="New list" aria-label="New list" />
          </form>
        </nav>
        <Show when={join.status() === 'rejected'}>
          <p class="error">Couldn't join: {join.error()?.message}</p>
        </Show>
        <Show when={current()}>
          {(list) => <List list={list()} todos={todos.rows().filter((t) => t.listId === list().id)} />}
        </Show>
      </Show>
      <Show when={lists.status() === 'error' || todos.status() === 'error'}>
        <p class="error">Lost the connection; retrying…</p>
      </Show>
      <Show when={!sync().online}>
        <p class="muted">
          Offline{sync().pending ? `: ${sync().pending} change${sync().pending > 1 ? 's' : ''} will be sent when the server is back` : ''}.
        </p>
      </Show>
    </main>
  )
}

function List(props: { list: ShapeRow<typeof myLists>; todos: ShapeRow<typeof myTodos>[] }) {
  const add = createMutation(addTodo)
  const leave = createMutation(leaveList)
  const [title, setTitle] = createSignal('')
  const [copied, setCopied] = createSignal(false)
  const sorted = createMemo(() => byCreation(props.todos))
  const left = createMemo(() => props.todos.filter((t) => !t.done).length)

  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    // Shows in the list now; the input is cleared without waiting for the server.
    add.mutate({ id: crypto.randomUUID(), listId: props.list.id, title: title() })
    setTitle('')
  }
  const share = async () => {
    await navigator.clipboard?.writeText(`${location.origin}/?join=${props.list.id}`)
    setCopied(true)
  }

  return (
    <section>
      <div class="row">
        <h2>{props.list.name}</h2>
        <span>
          <button onClick={share}>{copied() ? 'Link copied' : 'Share'}</button> <button onClick={() => leave.mutate({ listId: props.list.id })}>Leave</button>
        </span>
      </div>
      <form onSubmit={submit}>
        <input value={title()} onInput={(e) => setTitle(e.currentTarget.value)} placeholder="What needs doing?" aria-label="New todo" autofocus />
        <button disabled={!title().trim()}>Add</button>
      </form>
      <Show when={add.status() === 'rejected'}>
        <p class="error">Not saved: {add.error()?.message}</p>
      </Show>
      <ul>
        <For each={sorted()} keyed={(t) => t.id}>
          {(todo) => <Item todo={todo()} />}
        </For>
      </ul>
      <p class="muted">
        {props.todos.length ? `${left()} of ${props.todos.length} left` : 'Nothing to do. Share the list: whoever opens the link sees it and its changes live.'}
      </p>
    </section>
  )
}

function Item(props: { todo: ShapeRow<typeof myTodos> }) {
  const toggle = createMutation(toggleTodo)
  const rename = createMutation(renameTodo)
  const remove = createMutation(removeTodo)
  const [editing, setEditing] = createSignal(false)

  const save = (e: FocusEvent & { currentTarget: HTMLInputElement }) => {
    setEditing(false)
    const value = e.currentTarget.value
    if (value.trim() && value !== props.todo.title) rename.mutate({ id: props.todo.id, title: value })
  }

  return (
    <li class={{ done: props.todo.done }}>
      <input type="checkbox" checked={props.todo.done} onChange={() => toggle.mutate({ id: props.todo.id })} aria-label="Done" />
      <Show when={editing()} fallback={<span onDblClick={() => setEditing(true)}>{props.todo.title}</span>}>
        <input value={props.todo.title} autofocus aria-label="Title" onBlur={save} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
      </Show>
      <Show when={rename.status() === 'rejected'}>
        <small class="error">{rename.error()?.message}</small>
      </Show>
      <button onClick={() => remove.mutate({ id: props.todo.id })} aria-label={`Delete ${props.todo.title}`}>
        ✕
      </button>
    </li>
  )
}
