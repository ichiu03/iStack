// An ordinary Vite app but for this line, without which Vite doesn't take the port it is given.
export default { server: { port: Number(process.env.PORT) || 5173, strictPort: true } };
