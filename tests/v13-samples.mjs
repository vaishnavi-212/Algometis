// Sample submissions in every first-class language (shared by the v13 review tests).
// expect.time: regex for the inferred time complexity; expect.issues: rule kinds that must be found.

export const SAMPLES = {
  c: {
    question: 'Write a C program to sort n numbers in ascending order.',
    code: `#include <stdio.h>
int main(void) {
  int a[100], n, i, j, t;
  scanf("%d", &n);
  for (i = 0; i < n; i++) scanf("%d", &a[i]);
  for (i = 0; i < n - 1; i++)
    for (j = 0; j < n - i - 1; j++)
      if (a[j] > a[j + 1]) { t = a[j]; a[j] = a[j + 1]; a[j + 1] = t; }
  for (i = 0; i < n; i++) printf("%d ", a[i]);
  return 0;
}`,
    expect: { time: /n²/, detected: 'bubble_sort' },
  },
  cpp: {
    question: 'Write a C++ function to sort a vector of integers in ascending order.',
    code: `#include <iostream>
#include <vector>
using namespace std;

void bubbleSort(vector<int> a) {
  for (size_t i = 0; i < a.size(); i++)
    for (size_t j = 0; j + 1 < a.size() - i; j++)
      if (a[j] > a[j + 1]) swap(a[j], a[j + 1]);
}

int main() {
  vector<int> v;
  int n, x;
  cin >> n;
  for (int i = 0; i < n; i++) { cin >> x; v.push_back(x); }
  bubbleSort(v);
  for (auto& y : v) cout << y << endl;
  return 0;
}`,
    expect: { time: /n²/, issues: ['using_std', 'copy_param'], detected: 'bubble_sort' },
  },
  java: {
    question: 'Write a Java method binarySearch(int[] a, int key) that finds key in a sorted array.',
    code: `import java.util.*;

public class Main {
    static int binarySearch(int[] a, int key) {
        int lo = 0, hi = a.length - 1;
        while (lo <= hi) {
            int mid = (lo + hi) / 2;
            if (a[mid] == key) return mid;
            if (a[mid] < key) lo = mid + 1; else hi = mid - 1;
        }
        return -1;
    }

    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);
        int n = sc.nextInt();
        int[] a = new int[n];
        for (int i = 0; i < n; i++) a[i] = sc.nextInt();
        System.out.println(binarySearch(a, sc.nextInt()));
    }
}`,
    expect: { time: /log n/, issues: ['mid_overflow', 'resource'], detected: 'binary_search' },
  },
  python: {
    question: 'Write a Python function merge_sort(a) that sorts a list using divide and conquer.',
    code: `def merge_sort(a):
    if len(a) <= 1:
        return a
    mid = len(a) // 2
    left = merge_sort(a[:mid])
    right = merge_sort(a[mid:])
    out = []
    i = j = 0
    while i < len(left) and j < len(right):
        if left[i] <= right[j]:
            out.append(left[i])
            i += 1
        else:
            out.append(right[j])
            j += 1
    return out + left[i:] + right[j:]


def main():
    n = int(input())
    values = list(map(int, input().split())) if n else []
    print(*merge_sort(values))


main()`,
    expect: { time: /n log n/, detected: 'merge_sort' },
  },
  javascript: {
    question: 'Write a JavaScript program that sorts numbers in ascending order.',
    code: `const lines = require('fs').readFileSync(0, 'utf8').trim().split('\\n')
const n = Number(lines[0])
const values = n ? lines[1].split(' ').map(Number) : []
values.sort()
console.log(values.join(' '))`,
    expect: { time: /n log n/, issues: ['numeric_sort'] },
  },
  typescript: {
    question: 'Write a TypeScript function linearSearch(arr: number[], target: number) that returns the index of target or -1.',
    code: `function linearSearch(arr: number[], target: number): number {
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] === target) return i
  }
  return -1
}

const data: any = [4, 8, 15, 16, 23, 42]
console.log(linearSearch(data, 23))`,
    expect: { time: /O\(n\)/, issues: ['any'], detected: 'linear_search' },
  },
  go: {
    question: 'Write a Go program that sorts n integers in ascending order.',
    code: `package main

import "fmt"

func main() {
	var n int
	fmt.Scan(&n)
	a := make([]int, n)
	for i := 0; i < n; i++ {
		fmt.Scan(&a[i])
	}
	for i := 0; i < n; i++ {
		for j := 0; j < n-1-i; j++ {
			if a[j] > a[j+1] {
				a[j], a[j+1] = a[j+1], a[j]
			}
		}
	}
	fmt.Println(a)
}`,
    expect: { time: /n²/, detected: 'bubble_sort' },
  },
  rust: {
    question: 'Write a Rust program that reads numbers and prints them sorted.',
    code: `use std::io::{self, Read};

fn main() {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    let mut v: Vec<i64> = input.split_whitespace().skip(1).map(|x| x.parse().unwrap()).collect();
    v.sort();
    for x in v.iter() {
        let s = x.clone();
        println!("{}", s);
    }
}`,
    expect: { time: /n log n/, issues: ['unwrap'] },
  },
  csharp: {
    question: 'Write a C# program that prints the sum of n numbers.',
    code: `using System;
using System.Linq;

class Program {
    static long Sum(int[] a) {
        long s = 0;
        foreach (var x in a) s += x;
        return s;
    }

    static void Main(string[] args) {
        Console.ReadLine();
        var a = Console.ReadLine().Split(' ').Select(int.Parse).ToArray();
        Console.WriteLine(Sum(a));
    }
}`,
    expect: { time: /O\(n\)/ },
  },
}
