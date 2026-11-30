# Ironbar Docs

This is the project for the [ironbar](https://github.com/jakestanger/ironbar) documentation site, 
hosted at <https://ironb.ar>. 

The site uses Astro and the Starlight documentation framework. 
Documentation is pulled from the `docs` folder in the main repo, 
hydrated and fed type information from the published Ironbar JSON schema.

Overrides and additional pages can be placed in the standard `src/content/docs` folder.

Currently, the Corn language highlighting is checked into the repo.
Future versions will pull this in externally.

## Local development

Install dependencies with `pnpm install`.

To run the site locally, use `pnpm run dev`.

You can set `IRONBAR_SCHEMA_FILE=path/to/schema.json` to use a local file
rather than pulling the remote schema.

Similarly, set `IRONBAR_DOCS_DIR=path/to/ironbar/docs` to use local documentation
for the `master` version, rather than pulling it from GitHub.

Set `INCLUDE_VERSIONS=false` to only build the `master` version.
This makes builds much faster, and is used for previews of Ironbar pull requests.

The `GITHUB_TOKEN` environment variable must be set.
This does not require any special permissions.

## Configuration

Site settings live in `src/config.corn`.
This includes various options controlling how the site is built,
and various aliasing/link mapping options.

## Documentation parsing

Documentation is converted from the plain Markdown format into a rich MDX format
at compile time.

Any `%properties%` placeholders are replaced with a list of properties for the current type.
This can optionally include a type, eg `%properties:ClockModule%`, 
otherwise the type will attempt to be derived from the current page.
Name derivation is done by title-casing the page name and appending `Module`, eg `clock` --> `ClockModule`. 
This therefore only works for modules properties.

Additionally, you can use `%properties:ipc%` or `%properties:ipc:Type%` to reference types from the IPC schema. 
`root` can be used as a special type to refer to the top-level object.

