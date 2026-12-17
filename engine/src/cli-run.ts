// The shared ending of the engine's command-line tools: print the output, or the error and exit 1.
export function runCli(main: (argv: string[]) => Promise<string>): void {
  main(process.argv.slice(2)).then(
    (output) => console.log(output),
    (error: Error) => {
      console.error(error.message);
      process.exitCode = 1;
    },
  );
}
