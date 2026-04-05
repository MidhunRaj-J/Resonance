# Contributing to Resonance

Thank you for contributing.

## Development setup

1. Create and activate a virtual environment.
2. Install project and dev dependencies.

```bash
python -m venv .venv
.venv\Scripts\activate
pip install -e .[dev]
```

3. Install frontend dependencies.

```bash
cd web
npm install
```

## Before opening a pull request

Run backend tests:

```bash
pytest -q
```

Run frontend build:

```bash
cd web
npm run build
```

## Pull request guidelines

- Keep pull requests focused and small.
- Add tests for behavior changes.
- Update README when adding user-facing features.
- Include a concise summary of what changed and why.
