package com.example.hello;

/** Prints a greeting. */
public final class Hello {

    private Hello() {
    }

    static String greeting() {
        return "Hello, World!";
    }

    public static void main(String[] args) {
        System.out.println(greeting());
    }
}
