<template>
  <div class="grid min-h-screen place-items-center p-4">
    <main
      class="card card-border w-[min(24rem,100%)] bg-base-100 px-6 py-5 [&_.input]:w-full [&_form]:mt-4 [&_form]:flex [&_form]:flex-col [&_form]:gap-3.5"
    >
      <slot />
    </main>
  </div>
</template>
