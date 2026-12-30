# Help build RaiseSteady Guard

We want children to have room to explore, learn and practise good judgement. Help parents set clear limits and understand exactly what their computer can do. Small contributions are welcome.

## Share an idea

Use **Submit an idea** on the parent page or [write to the team](mailto:info@raisesteady.com?subject=RaiseSteady%20Guard%20idea). Tell us what you hoped to do, where you got stuck and what a good outcome would look like. The email opens as a draft. You choose what to send, or close it to send nothing.

For an ordinary bug or suggestion you can also [open a public issue](https://github.com/tengotengo23/raisesteady-guard/issues/new/choose). Use made-up names and test data. Leave out family details, browsing history, private screenshots, PINs, tokens, logs and recordings. See [private reporting](SECURITY.md) for sensitive problems and for content that is wrong for a child.

## Good places to start

- Try the parent page with a keyboard, at large text sizes or in Georgian or Russian. Tell us which step was difficult.
- Test a clean Windows, Ubuntu or Fedora installation in a disposable environment. Check browser contact, restart, recovery and removal. Record the operating system and browser versions.
- Suggest a short science experiment. Give a prediction, one variable to change, a measurable result and an everyday example. Explain where the simplified model stops applying.
- Review a story, recording or video for age, language, sponsorship, outbound links and rights to use it. Include the exact edition or public ID and why a family might choose it. A channel name alone cannot establish suitability.
- Add a test for an ordinary learning page that should stay available alongside a similar case that should be restricted.

## Send a change

Fork the repository and work on a small branch. Read [the build notes](docs/DEVELOPING.md). Use synthetic data and a disposable browser profile. Include the problem, a short description of the fix, remaining limitations and the checks run in the pull request.

```sh
npm install
npm run test:unit
npm run test:family
npm run build:ext
bash tools/build-agent.sh
```

The last command prepares the embedded data, runs Go checks and builds both Windows agents. Use the platform instructions in the build notes for installers and Linux packages. For any rule change, cover both an allowed and a blocked example. Include English, Georgian and Russian text for user-facing changes. Keep child activity on the device and explain any change to permissions or network access.

The code uses GPL-3.0-only. Check the [source licences](SOURCES.md) before adding material. Share your change as a pull request. Maintainers handle release signing and publication.
