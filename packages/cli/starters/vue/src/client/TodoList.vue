<script setup lang="ts">
import type { ShapeRow } from '@bolide/data'
import { useMutation } from '@bolide/vue'
import { computed, ref } from 'vue'
import { addTodo, leaveList, type myLists, type myTodos } from '../shared/schema.ts'
import TodoItem from './TodoItem.vue'

const props = defineProps<{ list: ShapeRow<typeof myLists>; todos: ShapeRow<typeof myTodos>[] }>()
const { mutate: add, status: addStatus, error: addError } = useMutation(addTodo)
const { mutate: leave } = useMutation(leaveList)
const title = ref('')
const copied = ref(false)
const sorted = computed(() => [...props.todos].sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
const left = computed(() => props.todos.filter((t) => !t.done).length)

function submit() {
  // Shows in the list now; the input is cleared without waiting for the server.
  add({ id: crypto.randomUUID(), listId: props.list.id, title: title.value })
  title.value = ''
}
async function share() {
  await navigator.clipboard?.writeText(`${location.origin}/?join=${props.list.id}`)
  copied.value = true
}
</script>

<template>
  <section>
    <div class="row">
      <h2>{{ list.name }}</h2>
      <span>
        <button @click="share">{{ copied ? 'Link copied' : 'Share' }}</button>
        {{ ' ' }}
        <button @click="leave({ listId: list.id })">Leave</button>
      </span>
    </div>
    <form @submit.prevent="submit">
      <input v-model="title" placeholder="What needs doing?" aria-label="New todo" autofocus />
      <button :disabled="!title.trim()">Add</button>
    </form>
    <p v-if="addStatus === 'rejected'" class="error">Not saved: {{ addError?.message }}</p>
    <ul>
      <TodoItem v-for="todo in sorted" :key="todo.id" :todo="todo" />
    </ul>
    <p class="muted">
      {{ todos.length ? `${left} of ${todos.length} left` : 'Nothing to do. Share the list: whoever opens the link sees it and its changes live.' }}
    </p>
  </section>
</template>
