export const port = Number(process.env.WIRELUDE_PORT || 4317)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid WIRELUDE_PORT.')
export const baseURL = 'http://127.0.0.1:' + port
