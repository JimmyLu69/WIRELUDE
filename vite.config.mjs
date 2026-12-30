import { defineConfig } from 'vite'
import { localize } from './scripts/localize.mjs'

export default defineConfig({
  plugins: [
    {
      name: 'wirelude-localize',
      enforce: 'pre',
      transform(code, id) {
        if (/\/src\/[^/]+\.tsx$/.test(id)) return { code: localize(code), map: null }
      },
    },
  ],
})
