<script setup lang="ts">
import type { ShapeRow } from '@bolide/data'
import { useMutation } from '@bolide/vue'
import { ref } from 'vue'
import { removeTodo, renameTodo, toggleTodo, type myTodos } from '../shared/schema.ts'

const props = defineProps<{ todo: ShapeRow<typeof myTodos> }>()
const { mutate: toggle } = useMutation(toggleTodo)
const { mutate: rename, status: renameStatus, error: renameError } = useMutation(renameTodo)
const { mutate: remove } = useMutation(removeTodo)
const editing = ref(false)

function save(e: Event) {
  editing.value = false
  const value = (e.target as HTMLInputElement).value
  if (value.trim() && value !== props.todo.title) rename({ id: props.todo.id, title: value })
}
</script>

<template>
  <li :class="{ done: todo.done }">
    <input type="checkbox" :checked="todo.done" aria-label="Done" @change="toggle({ id: todo.id })" />
    <input v-if="editing" :value="todo.title" autofocus aria-label="Title" @blur="save" @keydown.enter="($event.target as HTMLInputElement).blur()" />
    <span v-else @dblclick="editing = true">{{ todo.title }}</span>
    <small v-if="renameStatus === 'rejected'" class="error">{{ renameError?.message }}</small>
    <button :aria-label="`Delete ${todo.title}`" @click="remove({ id: todo.id })">✕</button>
  </li>
</template>
