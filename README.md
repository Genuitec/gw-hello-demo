# hello

`java -jar target/hello.jar` prints `Hello, World!`. One class, `Hello`, and one test class,
`HelloTest`, that pins the greeting. `main` ignores its arguments for now.

## Build and test
JDK 17 or later. The Maven wrapper downloads Maven on first use.

| | Command |
| --- | --- |
| Tier 1 | `./mvnw -B -q test -Dtest=HelloTest` |
| Tier 2 | `./mvnw -B verify` |
| Run | `java -jar target/hello.jar [name]` |

This repo was made from the gw repository's `samples/java-hello` for the gw demo video.
