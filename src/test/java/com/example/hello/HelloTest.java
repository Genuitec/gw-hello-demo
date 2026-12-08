package com.example.hello;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.Test;

class HelloTest {

    @Test
    void greetsTheWorld() {
        assertEquals("Hello, World!", Hello.greeting());
    }

    @Test
    void mainPrintsHelloWorld() {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        PrintStream original = System.out;
        System.setOut(new PrintStream(out, true, StandardCharsets.UTF_8));
        try {
            Hello.main(new String[0]);
        } finally {
            System.setOut(original);
        }
        assertEquals("Hello, World!", out.toString(StandardCharsets.UTF_8).strip());
    }
}
