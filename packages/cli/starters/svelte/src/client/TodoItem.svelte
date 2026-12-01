<script lang="ts">
  import type { ShapeRow } from '@bolide/data'
  import { removeTodo, renameTodo, toggleTodo, type myTodos } from '../shared/schema.ts'
  import { db } from './db.ts'

  let { todo }: { todo: ShapeRow<typeof myTodos> } = $props()
  const toggle = db.mutation(toggleTodo)
  const rename = db.mutation(renameTodo)
  const remove = db.mutation(removeTodo)
  let editing = $state(false)

  function save(e: FocusEvent) {
    editing = false
    const value = (e.currentTarget as HTMLInputElement).value
    if (value.trim() && value !== todo.title) rename.mutate({ id: todo.id, title: value })
  }
</script>

<li class={{ done: todo.done }}>
  <input type="checkbox" checked={todo.done} aria-label="Done" onchange={() => toggle.mutate({ id: todo.id })} />
  {#if editing}
    <!-- svelte-ignore a11y_autofocus -->
    <input value={todo.title} autofocus aria-label="Title" onblur={save} onkeydown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
  {:else}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <span ondblclick={() => (editing = true)}>{todo.title}</span>
  {/if}
  {#if $rename.status === 'rejected'}<small class="error">{$rename.error?.message}</small>{/if}
  <button aria-label={`Delete ${todo.title}`} onclick={() => remove.mutate({ id: todo.id })}>✕</button>
</li>
