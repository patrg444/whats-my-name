#!/usr/bin/env python3
"""
Offline Hugging Face SigLIP-2 prior builder for Whats-My-Name-Site.

Runs google/siglip2-so400m-patch14-384 (and benchmarks against google/siglip2-base-patch16-384)
on all 29 curated portraits in public/faces/ against a ~1,200-name diverse bank (including
every real name & alsoRight alias from src/people.js on strictly equal footing).

Outputs compact calibrated priors to src/ai-priors.json (< 250 KB).
"""

from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import sys
import time
import unicodedata
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

import numpy as np
import torch
from PIL import Image
from transformers import AutoModel, AutoProcessor

ROOT = Path(__file__).resolve().parent.parent
PEOPLE_JS = ROOT / "src" / "people.js"
FACES_DIR = ROOT / "public" / "faces"
OUT_JSON = ROOT / "src" / "ai-priors.json"

PRIMARY_MODEL = "google/siglip2-so400m-patch14-384"
BENCHMARK_MODEL = "google/siglip2-base-patch16-384"

COHORT_KEYS = [
    "female_young",
    "female_older",
    "female_vintage",
    "male_young",
    "male_older",
    "male_vintage",
    "neutral",
]

PROMPT_TEMPLATES = [
    "a portrait photo of a person named {name}",
    "a photo of someone named {name}",
    "a headshot of {name}",
    "hello my name is {name}",
]

DEMO_PROMPTS = {
    "female": [
        "a portrait photo of a woman",
        "a headshot of a female person",
        "a close-up photo of a lady",
    ],
    "male": [
        "a portrait photo of a man",
        "a headshot of a male person",
        "a close-up photo of a gentleman",
    ],
    "vintage": [
        "a vintage 1940s color photograph portrait",
        "a historical mid-century portrait from the 1940s",
        "an archival Library of Congress portrait from 1940",
    ],
    "older": [
        "a modern portrait photo of a middle-aged or older adult",
        "a contemporary headshot of a mature older person",
        "a photo of a senior adult",
    ],
    "young": [
        "a modern portrait photo of a young adult",
        "a contemporary headshot of someone in their twenties or thirties",
        "a modern photo of a young person",
    ],
}

# Curated diverse first-name bank: (name, gender_tag, era_tag)
# gender_tag: 'F' female, 'M' male, 'U' unisex
# era_tag: 'V' vintage/1940s-friendly, 'O' mature/older-adult-friendly, 'Y' young/modern, 'T' timeless
RAW_NAME_GROUPS: list[tuple[str, str, list[str]]] = [
    # --- Classic / Vintage & Timeless Female ---
    ("F", "V", [
        "Dorothy", "Dot", "Dottie", "Irene", "Marcella", "Lorena", "Helen", "Betty",
        "Margaret", "Mildred", "Frances", "Ruth", "Virginia", "Evelyn", "Alice", "Clara",
        "Florence", "Edith", "Agnes", "Beatrice", "Rose", "Grace", "Lillian", "Ethel",
        "Gladys", "Hazel", "Eleanor", "Ellie", "Nora", "Nell", "Martha", "Josephine",
        "Marian", "Marion", "Marjorie", "Lois", "Doris", "Jean", "Joan", "Joyce",
        "Shirley", "Norma", "Phyllis", "Beverly", "Marilyn", "Gloria", "Audrey", "Lucille",
        "Bernice", "Pauline", "Geraldine", "Esther", "Alma", "Pearl", "Ruby", "Clara",
        "Mabel", "Myrtle", "Bessie", "Vera", "Viola", "Blanche", "Ada", "Cora",
        "Ida", "Mae", "Louise", "Harriet", "Henrietta", "Winifred", "Constance", "Sylvia",
        "Charlotte", "Catherine", "Katherine", "Kathleen", "Ann", "Anne", "Jane", "Mary",
        "Patricia", "Barbara", "Elizabeth", "Marie", "Carolyn", "Janet", "Virginia", "Peggy",
        "Dolores", "Wanda", "Juanita", "Ramona", "Lorraine", "Eileen", "Rita", "Theresa",
        "Jeanette", "Arlene", "Roberta", "Loretta", "Georgia", "Wilma", "Vivian", "Maxine",
        "June", "Elsie", "Nadine", "Faye", "Bette", "Patsy", "Connie", "Bonnie",
        "Eunice", "Beryl", "Enid", "Gwendolyn", "Millicent", "Muriel", "Myra", "Nola",
        "Opal", "Priscilla", "Rosalie", "Sybil", "Thelma", "Velma", "Verna", "Zelda",
        "Clarice", "Estelle", "Eugenia", "Fanny", "Flossie", "Frieda", "Gertie", "Goldie",
        "Hattie", "Hilda", "Inez", "Irma", "Jennie", "Jewel", "Josie", "Lottie",
        "Lula", "Mattie", "Maude", "Minnie", "Mollie", "Nellie", "Nettie", "Nora",
        "Ollie", "Sadie", "Sallie", "Tillie", "Vada", "Vesta", "Winnie", "Zora",
    ]),
    # --- Mature / Older-Adult Skewing Female ---
    ("F", "O", [
        "Deborah", "Debra", "Deb", "Debbie", "Linda", "Lynda", "Susan", "Sue", "Susie",
        "Suzy", "Elaine", "Lynn", "Lynne", "Michele", "Michelle", "Melanie", "Mel",
        "Olga", "Karen", "Nancy", "Donna", "Carol", "Sandra", "Brenda", "Pamela",
        "Sharon", "Cynthia", "Diane", "Diane", "Christine", "Cheryl", "Janet", "Janice",
        "Denise", "Kathleen", "Judith", "Judy", "Beverly", "teresa", "Theresa", "Paula",
        "Kathy", "Cathy", "Cindy", "Sandy", "Wendy", "Gail", "Valerie", "Lori",
        "Jill", "Julie", "Laura", "Lisa", "Mary", "Patricia", "Barbara", "Robin",
        "Kimberly", "Kim", "Rhonda", "Tammy", "Tracy", "Dawn", "Tina", "Sherry",
        "Sheila", "Joanne", "Joanna", "Maureen", "Colleen", "Eileen", "Noreen", "Bridget",
        "Miriam", "Naomi", "Judith", "Esther", "Suzanne", "Annette", "Jeanne", "Monique",
        "Chantal", "Sylvie", "Martine", "Brigitte", "Nathalie", "Veronique", "Claire",
        "Marianne", "Rosalind", "Gillian", "Fiona", "Heather", "Alison", "Lesley",
        "Jacqueline", "Angela", "Caroline", "Francesca", "Beatriz", "Carmen", "Dolores",
        "Pilar", "Mercy", "Glenda", "Belinda", "Yvonne", "Marcia", "Regina", "Renee",
        "Adrienne", "Aileen", "Alison", "Andrea", "Anita", "Annabelle", "Antoinette", "April",
        "Audra", "Beth", "Bonnie", "Candace", "Carla", "Carmen", "Carol", "Charlene",
        "Christina", "Christine", "Claudia", "Colleen", "Darlene", "Deanna", "Debbie", "Delia",
        "Dianne", "Dolores", "Dora", "Edna", "Eileen", "Elisa", "Ellen", "Erica",
        "Erin", "Felicia", "Gina", "Gloria", "Gretchen", "Heidi", "Holly", "Iris",
        "Janelle", "Jeanine", "Jillian", "Jocelyn", "Joy", "Juanita", "Katrina", "Kay",
        "Kristen", "Kristin", "Kristina", "Lana", "Laurie", "Leigh", "Lenore", "Lorna",
        "Lydia", "Marlene", "Marsha", "Marta", "Maura", "Melinda", "Melissa", "Meredith",
        "Mona", "Monica", "Nadia", "Natalie", "Nora", "Pamela", "Patty", "Penny",
        "Priscilla", "Rachael", "Ramona", "Rhoda", "Rochelle", "Rosemary", "Roxanne", "Sabrina",
        "Sally", "Sandra", "Selma", "Sherri", "Sonia", "Stacy", "Suzanne", "Tabitha",
        "Tamara", "Tanya", "Tara", "Tiffany", "Tonya", "Trisha", "Ursula", "Vanessa",
        "Vicki", "Vicky", "Wanda", "Wendy", "Whitney", "Yolanda", "Zoe",
        "Allison", "Angelica", "April", "Becky", "Bethany", "Bianca", "Brandi", "Brandy",
        "Breanna", "Briana", "Bridgette", "Camille", "Candice", "Cara", "Carissa", "Carla",
        "Carly", "Carmela", "Carmen", "Carrie", "Cassandra", "Cassidy", "Catalina", "Cecelia",
        "Cecilia", "Celeste", "Celina", "Celine", "Charlene", "Chelsea", "Cheri", "Cherie",
        "Cheryl", "Christa", "Christi", "Christie", "Christina", "Christy", "Cindy", "Claire",
        "Clarissa", "Colleen", "Connie", "Constance", "Cora", "Corinne", "Courtney", "Crystal",
        "Cynthia", "Daisy", "Dana", "Daniella", "Daphne", "Darlene", "Dawn", "Deana",
        "Deanna", "Debbie", "Debora", "Deborah", "Debra", "Delia", "Denise", "Desiree",
        "Diana", "Diane", "Dianna", "Dianne", "Dina", "Dolores", "Dominique", "Donna",
    ]),
    # --- Modern / Young Adult Skewing Female ---
    ("F", "Y", [
        "Emma", "Olivia", "Sophia", "Ava", "Mia", "Isabella", "Amelia", "Harper",
        "Abigail", "Chloe", "Lily", "Zoe", "Maya", "Ella", "Leah", "Hannah",
        "Madison", "Ashley", "Jessica", "Amanda", "Megan", "Lauren", "Rachel", "Rebecca",
        "Nicole", "Stephanie", "Amber", "Brittany", "Danielle", "Kayla", "Samantha",
        "Victoria", "Natalie", "Grace", "Brooklyn", "Savannah", "Aria", "Scarlett", "Layla",
        "Aubrey", "Zoe", "Zoey", "Penelope", "Riley", "Nora", "Hazel", "Ellie",
        "Lillian", "Addison", "Eleanor", "Stella", "Mila", "Paisley", "Skylar", "Violet",
        "Aurora", "Luna", "Nova", "Willow", "Emilia", "Everly", "Kinsley", "Elena",
        "Naomi", "Aaliyah", "Kylie", "Mackenzie", "Paige", "Brooke", "Sydney", "Hailey",
        "Haley", "Alyssa", "Brianna", "Jasmine", "Destiny", "Sierra", "Cheyenne", "Tessa",
        "Clara", "Ruby", "Ivy", "Sadie", "Piper", "Peyton", "Cora", "Sienna",
        "Gemma", "Freya", "Imogen", "Phoebe", "Poppy", "Daisy", "Maisie", "Evie",
        "Isla", "Esme", "Millie", "Rosie", "Molly", "Erin", "Bethany", "Charlotte",
        "Talia", "Maddison", "Zara", "Lyla", "Eliza", "Genevieve", "Vivienne", "Juliet",
    ]),
    # --- Timeless & International Female ---
    ("F", "T", [
        "Anna", "Sarah", "Sara", "Julia", "Maria", "María", "Sofia", "Sofía", "Lucia",
        "Lucía", "Camila", "Valentina", "Gabriela", "Valeria", "Adriana", "Alejandra",
        "Mariana", "Fernanda", "Carolina", "Andrea", "Claudia", "Marta", "Ines", "Inés",
        "Ana", "Rosa", "Eva", "Helena", "Cristina", "Patricia", "Mónica", "Verónica",
        "Céline", "Élodie", "Camille", "Sophie", "Madeleine", "Amélie", "Delphine",
        "Aurélie", "Isabelle", "Valérie", "Véronique", "Sandrine", "Chloé", "Zoë", "Renée",
        "Astrid", "Ingrid", "Freja", "Sigrid", "Linnea", "Maja", "Klara", "Elsa",
        "Chiara", "Giulia", "Federica", "Alessandra", "Silvia", "Beatrice", "Sara",
        "Natasha", "Natalia", "Tatiana", "Svetlana", "Irina", "Katya", "Anastasia",
        "Ekaterina", "Daria", "Vera", "Nadia", "Elena", "Oksana", "Alina", "Polina",
        "Ksenia", "Yulia", "Lada", "Mila", "Nina", "Tamara", "Galina", "Lyudmila",
        "Hana", "Jana", "Petra", "Katarina", "Zuzana", "Agnieszka", "Kasia", "Malgorzata",
        "Priya", "Ananya", "Kavita", "Neha", "Pooja", "Sunita", "Lakshmi", "Meera",
        "Deepika", "Divya", "Shreya", "Riya", "Aishwarya", "Nandini", "Sonia", "Ritu",
        "Aisha", "Fatima", "Zainab", "Mariam", "Yasmin", "Noor", "Salma", "Leila",
        "Amira", "Huda", "Samira", "Rania", "Soraya", "Farah", "Lina", "Dina",
        "Mei", "Ling", "Jing", "Fang", "Hui", "Xin", "Yan", "Yuki", "Haruka",
        "Sakura", "Aoi", "Yuna", "Hina", "Mina", "Ji-yeon", "Seo-yeon", "Min-ji",
        "Soo-jin", "Eun-ji", "Amara", "Zuri", "Nia", "Makena", "Amina", "Chidinma",
        "Ngozi", "Abeba", "Imani", "Sanaa", "Thandiwe", "Ayodele", "Folake",
    ]),
    # --- Classic / Vintage & Timeless Male ---
    ("M", "V", [
        "Roy", "John", "Jon", "Johnny", "Jack", "Daniel", "Dan", "Danny", "Les",
        "Leslie", "Lester", "Walter", "Harold", "Arthur", "Albert", "Raymond", "Eugene",
        "Howard", "Clarence", "Ernest", "Herbert", "Norman", "Stanley", "Alfred", "Ralph",
        "Earl", "Carl", "Fred", "Harry", "George", "Edward", "Frank", "Charles",
        "Robert", "William", "James", "Richard", "Thomas", "Tom", "Tommy", "Joseph",
        "Donald", "Kenneth", "Paul", "Ronald", "Gerald", "Lawrence", "Leonard", "Marvin",
        "Melvin", "Clifford", "Elmer", "Floyd", "Lloyd", "Vernon", "Warren", "Willard",
        "Cecil", "Chester", "Clyde", "Edgar", "Edwin", "Francis", "Gordon", "Herman",
        "Homer", "Hugh", "Irving", "Leo", "Lewis", "Louis", "Milton", "Morris",
        "Oscar", "Otis", "Percy", "Roland", "Roscoe", "Russell", "Sidney", "Theodore",
        "Victor", "Virgil", "Wallace", "Wesley", "Wilbur", "Arnold", "Bernard", "Bernie",
        "Alvin", "Calvin", "Claude", "Curtis", "Dale", "Dean", "Delbert", "Duane",
        "Everett", "Franklin", "Glenn", "Harvey", "Ira", "Jerome", "Leroy", "Lyle",
        "Marion", "Maurice", "Orville", "Otto", "Perry", "Rufus", "Sam", "Samuel",
    ]),
    # --- Mature / Older-Adult Skewing Male ---
    ("M", "O", [
        "Jonathan", "Johnathan", "Jonathon", "Mark", "Marc", "Simon", "Roger", "Rodger",
        "Nigel", "Ivan", "Vanya", "Christopher", "Chris", "Topher", "Rodney", "Rod",
        "Michael", "David", "Stephen", "Steven", "Steve", "Peter", "Kevin", "Brian",
        "Gary", "Larry", "Jeffrey", "Jeff", "Gregory", "Greg", "Scott", "Eric",
        "Timothy", "Tim", "Anthony", "Tony", "Dennis", "Jerry", "Terry", "Randy",
        "Wayne", "Bruce", "Keith", "Derek", "Trevor", "Graham", "Colin", "Ian",
        "Malcolm", "Douglas", "Duncan", "Neil", "Craig", "Gavin", "Stuart", "Allan",
        "Alan", "Darren", "Philip", "Phillip", "Martin", "Vincent", "Patrick", "Kenneth",
        "Ken", "Douglas", "Doug", "Ronald", "Ron", "Don", "Richard", "Rick",
        "Ricky", "Bob", "Bobby", "Bill", "Billy", "Jim", "Jimmy", "Mike",
        "Mikey", "Dave", "Joe", "Andy", "Andrew", "Matthew", "Matt", "Paul",
        "Edward", "Ed", "Charles", "Charlie", "Raymond", "Ray", "Barry", "Clive",
        "Geoffrey", "Geoff", "Alistair", "Alec", "Alastair", "Hamish", "Murray", "Ross",
        "Gareth", "Glyn", "Huw", "Iain", "Kieran", "Liam", "Niall", "Sean",
        "Declan", "Brendan", "Cormac", "Fergus", "Eamon", "Gerard", "Gerry", "Neville",
        "Terence", "Reginald", "Cyril", "Desmond", "Kenrick", "Winston", "Vernon",
    ]),
    # --- Modern / Young Adult Skewing Male ---
    ("M", "Y", [
        "Liam", "Noah", "Oliver", "Elijah", "Mateo", "Lucas", "Levi", "Asher",
        "Ethan", "Logan", "Aiden", "Jackson", "Mason", "Jacob", "Sebastian", "Caleb",
        "Ryan", "Nathan", "Dylan", "Owen", "Wyatt", "Luke", "Gabriel", "Julian",
        "Grayson", "Leo", "Jayden", "Carter", "Isaac", "Lincoln", "Hudson", "Ezra",
        "Maverick", "Elias", "Colton", "Landon", "Adrian", "Nolan", "Hunter", "Connor",
        "Cameron", "Eli", "Cooper", "Brayden", "Jaxon", "Carson", "Declan", "Micah",
        "Rowan", "Miles", "Milo", "Theo", "Silas", "Jasper", "Felix", "Finn",
        "Axel", "Kai", "Jude", "Ryder", "Sawyer", "Bennett", "Parker", "Harrison",
        "Tyler", "Brandon", "Justin", "Zachary", "Zach", "Kyle", "Austin", "Jordan",
        "Cody", "Trevor", "Blake", "Chase", "Cole", "Jared", "Travis", "Garrett",
        "Dustin", "Corey", "Brett", "Shane", "Chad", "Brad", "Bradley", "Tanner",
        "Caden", "Hayden", "Kaden", "Gavin", "Evan", "Ian", "Aaron", "Adam",
        "Noah", "Alfie", "Archie", "Charlie", "Freddie", "Harry", "Oscar", "Toby",
        "Callum", "Rhys", "Finlay", "Theo", "Reuben", "Harvey", "Jenson", "Louie",
    ]),
    # --- Timeless & International Male ---
    ("M", "T", [
        "Benjamin", "Ben", "Henry", "Alexander", "Alex", "Nicholas", "Nick", "Samuel",
        "Joseph", "Jacob", "Luke", "Matthew", "Andrew", "Thomas", "Daniel", "John",
        "William", "James", "Robert", "Michael", "David", "Richard", "Charles", "Peter",
        "Paul", "Mark", "Stephen", "George", "Edward", "Philip", "Simon", "Adam",
        "Aaron", "Nathan", "Joshua", "Josh", "Christian", "Eric", "Jason", "Kevin",
        "Brian", "Timothy", "Jeffrey", "Gregory", "Scott", "Kenneth", "Steven", "Anthony",
        "Jean", "Pierre", "Luc", "Henri", "Jacques", "André", "François", "Michel",
        "Philippe", "Alain", "Gérard", "Laurent", "Olivier", "Julien", "Antoine", "Nicolas",
        "Matthieu", "Bastien", "Théo", "Hugo", "Romain", "Clément", "Sébastien", "Maxime",
        "Søren", "Lars", "Erik", "Anders", "Henrik", "Björn", "Mikkel", "Kasper",
        "Jonas", "Lukas", "Tobias", "Stefan", "Hans", "Klaus", "Dieter", "Wolfgang",
        "Matteo", "Marco", "Luca", "Giovanni", "Giuseppe", "Alessandro", "Lorenzo", "Davide",
        "Federico", "Simone", "Andrea", "Gabriele", "Tommaso", "Edoardo", "Riccardo",
        "José", "Carlos", "Juan", "Luis", "Miguel", "Jorge", "Alejandro", "Diego",
        "Javier", "Fernando", "Ricardo", "Eduardo", "Sergio", "Pablo", "Raúl", "Andrés",
        "Manuel", "Francisco", "Antonio", "Pedro", "Rafael", "Rodrigo", "Santiago", "Sebastián",
        "Tomás", "Nicolás", "Ángel", "Óscar", "Héctor", "Víctor", "Iván", "Mario",
        "Jakub", "Marek", "Piotr", "Tomasz", "Pavel", "Karel", "Milan", "Jan",
        "Petr", "Łukasz", "Wojciech", "Krzysztof", "Marcin", "Michal", "Tomas", "Ondrej",
        "Nikolai", "Dmitri", "Alexei", "Sergei", "Boris", "Oleg", "Vladimir", "Yuri",
        "Mikhail", "Andrei", "Maxim", "Artem", "Anton", "Kirill", "Ilya", "Pavel",
        "Viktor", "Roman", "Igor", "Vadim", "Ruslan", "Denis", "Evgeny", "Konstantin",
        "Wei", "Ming", "Jun", "Chen", "Hao", "Lei", "Yang", "Bo",
        "Kenji", "Hiroshi", "Takeshi", "Ren", "Sora", "Haruto", "Yuto", "Kaito",
        "Min-ho", "Ji-hoon", "Hyun", "Joon", "Tae-hyun", "Seung", "Sung-min", "Dong-hyun",
        "Arjun", "Aarav", "Rohan", "Vikram", "Amit", "Rahul", "Raj", "Sanjay",
        "Deepak", "Nikhil", "Karan", "Siddharth", "Vivek", "Anil", "Suresh", "Pranav",
        "Omar", "Ali", "Hassan", "Tariq", "Khalid", "Samir", "Kareem", "Amir",
        "Yusuf", "Ibrahim", "Mustafa", "Zayd", "Bilal", "Nabil", "Rami", "Fadi",
        "Kwame", "Kofi", "Chidi", "Tunde", "Ade", "Thabo", "Sipho", "Samuel",
        "Emeka", "Oluwaseun", "Babatunde", "Kelechi", "Tendai", "Dawit", "Abebe",
        "Abel", "Abraham", "Adolfo", "Ahmad", "Ahmed", "Aidan", "Alan", "Albert",
        "Alejandro", "Alfonso", "Alfredo", "Alvaro", "Amos", "Angelo", "Anton", "Armando",
        "Arturo", "August", "Aurelio", "Bart", "Benito", "Bernardo", "Bram", "Brendan",
        "Brent", "Brice", "Brock", "Bruno", "Bryan", "Bryce", "Byron", "Cesar",
        "Christian", "Claudio", "Clayton", "Clement", "Cliff", "Clint", "Conrad", "Corbin",
        "Cornelius", "Cristian", "Damian", "Damon", "Dante", "Darius", "Darnell", "Darrell",
        "Darwin", "Derrick", "Devin", "Devon", "Dexter", "Diego", "Dion", "Dominic",
        "Donovan", "Dorian", "Drew", "Duncan", "Dwight", "Dwayne", "Earnest", "Eddie",
        "Edgar", "Edison", "Edmund", "Eduardo", "Elijah", "Elliot", "Elliott", "Ellis",
        "Elmer", "Elton", "Elvis", "Emanuel", "Emilio", "Emmanuel", "Enrique", "Ernesto",
        "Esteban", "Ezekiel", "Fabian", "Felipe", "Fidel", "Floyd", "Forrest", "Franklin",
        "Frederic", "Frederick", "Gabe", "Gael", "Garry", "Gideon", "Gilbert", "Gino",
        "Glen", "Grady", "Grant", "Gustavo", "Guy", "Harlan", "Harley", "Harmon",
        "Harrison", "Heath", "Hector", "Herbert", "Herschel", "Hiram", "Horace", "Hubert",
        "Hugh", "Hugo", "Humberto", "Ignacio", "Ira", "Irvin", "Ismael", "Israel",
        "Issac", "Jaime", "Jairo", "Jamal", "Jared", "Jarvis", "Jasper", "Javier",
        "Jean", "Jefferson", "Jermaine", "Jerome", "Jess", "Jesse", "Jesus", "Joaquin",
        "Joel", "Joey", "Johan", "Jonas", "Jonah", "Jonathan", "Jordan", "Jorge",
        "Jose", "Josef", "Josh", "Josiah", "Juan", "Julian", "Julio", "Julius",
        "Junior", "Justin", "Karl", "Keith", "Kelvin", "Kendall", "Kendrick", "Kent",
        "Kermit", "Kerry", "Kevin", "Kirk", "Kobe", "Kurt", "Kurtis", "Kyle",
        "Lamar", "Lance", "Landon", "Lane", "Lanny", "Laurence", "Lazaro", "Leland",
        "Len", "Lenny", "Leo", "Leon", "Leonard", "Leonardo", "Leopold", "Lester",
        "Levi", "Lewis", "Lincoln", "Lionel", "Lloyd", "Logan", "Lonnie", "Loren",
        "Lorenzo", "Louie", "Louis", "Lowell", "Lucas", "Luciano", "Lucien", "Luis",
        "Luke", "Luther", "Lyle", "Lyman", "Mack", "Malik", "Manuel", "Marc",
        "Marcel", "Marcelo", "Marco", "Marcos", "Marcus", "Mariano", "Mario", "Marion",
        "Mark", "Marlon", "Marshall", "Martin", "Marty", "Marvin", "Mason", "Mateo",
        "Mathew", "Matt", "Matthew", "Maurice", "Mauricio", "Max", "Maximilian", "Maxwell",
        "Maynard", "Melvin", "Merle", "Merrill", "Mervin", "Micah", "Michael", "Micheal",
        "Miguel", "Mike", "Miles", "Millard", "Milo", "Milton", "Mitchell", "Mohamed",
        "Mohammad", "Mohammed", "Moises", "Monroe", "Monte", "Morgan", "Morris", "Moses",
        "Murray", "Myles", "Myron", "Nate", "Nathan", "Nathaniel", "Neal", "Ned",
        "Neil", "Nelson", "Nestor", "Neville", "Newton", "Nicholas", "Nick", "Nickolas",
        "Nicolas", "Nigel", "Noah", "Noble", "Noe", "Noel", "Nolan", "Norbert",
        "Norm", "Norman", "Norris", "Octavio", "Odell", "Odis", "Olen",
        "Olin", "Oliver", "Ollie", "Omar", "Orlando", "Orval", "Orville", "Oscar",
        "Osvaldo", "Otis", "Otto", "Owen", "Pablo", "Palmer", "Parker", "Pasquale",
        "Pat", "Patrick", "Paul", "Pedro", "Percy", "Perry", "Pete", "Peter",
        "Phil", "Philip", "Phillip", "Pierre", "Porfirio", "Porter", "Preston", "Prince",
        "Quentin", "Quincy", "Quinn", "Quintin", "Rafael", "Raleigh", "Ralph", "Ramiro",
        "Ramon", "Randal", "Randall", "Randolph", "Randy", "Raphael", "Raul", "Ray",
        "Raymond", "Raymundo", "Reed", "Refugio", "Reggie", "Reginald", "Reid", "Reinaldo",
        "Rene", "Reuben", "Rex", "Reynaldo", "Rhett", "Ricardo", "Rich", "Richard",
        "Richie", "Rick", "Rickey", "Rickie", "Ricky", "Rico", "Rigoberto", "Riley",
        "Rob", "Robbie", "Robby", "Robert", "Roberto", "Robin", "Rocco", "Rocky",
        "Rod", "Roderick", "Rodger", "Rodney", "Rodolfo", "Rodrigo", "Rogelio", "Roger",
        "Roland", "Rolando", "Roman", "Romeo", "Ron", "Ronald", "Ronnie", "Ronny",
        "Roosevelt", "Rory", "Roscoe", "Ross", "Roy", "Royal", "Royce", "Ruben",
        "Rudolph", "Rudy", "Rufus", "Rupert", "Russ", "Russel", "Russell", "Rusty",
        "Ryan", "Sal", "Salvador", "Salvatore", "Sam", "Sammy", "Samuel", "Sanford",
        "Sang", "Santiago", "Santos", "Saul", "Scot", "Scott", "Scottie", "Scotty",
        "Sean", "Sebastian", "Sergio", "Seth", "Seymour", "Shane", "Shannon", "Shaun",
        "Shawn", "Shelby", "Sheldon", "Shelton", "Sherman", "Sid", "Sidney", "Silas",
        "Simon", "Sol", "Solomon", "Sonny", "Spencer", "Stacey", "Stacy", "Stan",
        "Stanley", "Stefan", "Stephan", "Stephen", "Sterling", "Steve", "Steven", "Stevie",
        "Stewart", "Stuart", "Sung", "Sydney", "Sylvester", "Tad", "Tanner", "Taylor",
        "Ted", "Teddy", "Terence", "Terrance", "Terrell", "Terrence", "Terry", "Thad",
        "Thaddeus", "Thanh", "Theo", "Theodore", "Theron", "Thomas", "Thurman", "Tim",
        "Timmy", "Timothy", "Toby", "Tod", "Todd", "Tom", "Tomas", "Tommie",
        "Tommy", "Toney", "Tony", "Tory", "Tracey", "Tracy", "Travis", "Trent",
        "Trenton", "Trevor", "Trey", "Trinidad", "Tristan", "Troy", "Truman", "Tuan",
        "Ty", "Tyler", "Tyree", "Tyrell", "Tyrone", "Tyson", "Ulysses", "Val",
        "Valentin", "Valentine", "Van", "Vance", "Vaughn", "Vern", "Vernon", "Vicente",
        "Victor", "Vince", "Vincent", "Vincenzo", "Virgil", "Vito", "Wade", "Waldo",
        "Walker", "Wallace", "Wally", "Walter", "Walton", "Ward", "Warner", "Warren",
        "Waylon", "Wayne", "Weldon", "Wendell", "Werner", "Wes", "Wesley", "Weston",
        "Whitney", "Wilber", "Wilbert", "Wilbur", "Wilburn", "Wiley", "Wilford", "Wilfred",
        "Wilfredo", "Will", "Willard", "William", "Williams", "Willie", "Willis", "Willy",
        "Wilmer", "Wilson", "Wilton", "Winford", "Winfred", "Winston", "Woodrow",
        "Wyatt", "Xavier", "Zachariah", "Zachary", "Zachery", "Zack", "Zane",
    ]),
    # --- Unisex / Gender-Neutral ---
    ("U", "T", [
        "Alex", "Sam", "Jordan", "Taylor", "Morgan", "Casey", "Riley", "Avery",
        "Jamie", "Cameron", "Quinn", "Rowan", "Skyler", "Peyton", "Parker", "Dakota",
        "Reese", "Charlie", "Robin", "Kerry", "Terry", "Pat", "Chris", "Lee",
        "Kim", "Tracy", "Stacey", "Dana", "Shannon", "Kelly", "Courtney", "Lindsay",
        "Jesse", "Jessie", "Blake", "Hayden", "Kendall", "Sidney", "Sydney", "Francis",
        "Gale", "Gail", "Jody", "Jodie", "Kiran", "Sasha", "Misha", "Nikita",
        "Rory", "Finley", "Sage", "Eden", "River", "Phoenix", "Tatum", "Emerson",
        "Remy", "Jean", "Rene", "René", "Dominique", "Camille", "Sora", "Haru",
    ]),
]


def nfc_lower(text: str) -> str:
    return unicodedata.normalize("NFC", text).strip().lower()


def load_people() -> list[dict]:
    out = subprocess.check_output(
        ["node", "-e", "import('./src/people.js').then(m => console.log(JSON.stringify(m.madeUp.people)))"],
        cwd=ROOT,
        text=True,
    )
    return json.loads(out)


def build_name_bank(people: list[dict]) -> list[dict]:
    """Builds ~1,100-1,300 unique names, including every real name & alsoRight alias on equal footing."""
    by_key: dict[str, dict] = {}
    for gender, era, items in RAW_NAME_GROUPS:
        for raw in items:
            name = unicodedata.normalize("NFC", raw.strip())
            if not name:
                continue
            # Fix accidental lowercase like 'teresa'
            if name == name.lower():
                name = name.capitalize()
            key = nfc_lower(name)
            if key not in by_key:
                by_key[key] = {"name": name, "gender": gender, "era": era, "seen": {gender}}
            else:
                # If a name appears in multiple groups (e.g. Unisex + Male), prefer U if mixed gender
                prev = by_key[key]
                prev["seen"].add(gender)
                if prev["gender"] != gender and "U" not in (prev["gender"], gender):
                    prev["gender"] = "U"

    # Ensure every real name & alsoRight from src/people.js is present (no special boosting!)
    missing = []
    for person in people:
        for candidate in [person["name"], *(person.get("alsoRight") or [])]:
            name = unicodedata.normalize("NFC", candidate.strip())
            key = nfc_lower(name)
            if key not in by_key:
                by_key[key] = {"name": name, "gender": "U", "era": "T", "seen": set()}
                missing.append(name)

    if missing:
        print(f"Added {len(missing)} people.js aliases not in base groups: {missing}")

    bank = sorted(by_key.values(), key=lambda x: x["name"].casefold())
    return bank


def extract_features(output) -> torch.Tensor:
    if isinstance(output, torch.Tensor):
        return output
    if hasattr(output, "pooler_output") and output.pooler_output is not None:
        return output.pooler_output
    if hasattr(output, "image_embeds"):
        return output.image_embeds
    if hasattr(output, "text_embeds"):
        return output.text_embeds
    if isinstance(output, (tuple, list)):
        return output[0]
    raise TypeError(f"Unsupported feature output type: {type(output)}")


def encode_texts(model, processor, texts: list[str], device: str, batch_size: int = 128) -> np.ndarray:
    chunks = []
    with torch.inference_mode():
        for i in range(0, len(texts), batch_size):
            batch = texts[i : i + batch_size]
            inputs = processor(
                text=batch,
                padding="max_length",
                max_length=64,
                truncation=True,
                return_tensors="pt",
            ).to(device)
            feats = extract_features(model.get_text_features(**inputs)).float()
            feats = feats / feats.norm(dim=-1, keepdim=True).clamp(min=1e-8)
            chunks.append(feats.cpu().numpy())
    return np.concatenate(chunks, axis=0)


def encode_images(model, processor, images: list[Image.Image], device: str, batch_size: int = 16) -> np.ndarray:
    chunks = []
    with torch.inference_mode():
        for i in range(0, len(images), batch_size):
            batch = images[i : i + batch_size]
            inputs = processor(images=batch, return_tensors="pt").to(device)
            # Match model dtype for pixel_values if fp16 on MPS
            if device == "mps" and "pixel_values" in inputs:
                inputs["pixel_values"] = inputs["pixel_values"].to(dtype=next(model.parameters()).dtype)
            feats = extract_features(model.get_image_features(**inputs)).float()
            feats = feats / feats.norm(dim=-1, keepdim=True).clamp(min=1e-8)
            chunks.append(feats.cpu().numpy())
    return np.concatenate(chunks, axis=0)


def compute_model_embeddings(model_id: str, people: list[dict], bank: list[dict], device: str):
    t0 = time.perf_counter()
    dtype = torch.float16 if device == "mps" else torch.float32
    processor = AutoProcessor.from_pretrained(model_id)
    model = AutoModel.from_pretrained(model_id, dtype=dtype).to(device).eval()

    # Load all 29 portraits
    images = []
    for person in people:
        img_path = FACES_DIR / f"{person['id']}.jpg"
        if not img_path.exists():
            raise FileNotFoundError(f"Missing portrait: {img_path}")
        images.append(Image.open(img_path).convert("RGB"))

    img_feats = encode_images(model, processor, images, device)

    # Encode 4-prompt ensemble for each name in bank
    name_embs_sum = np.zeros((len(bank), img_feats.shape[1]), dtype=np.float32)
    names_only = [item["name"] for item in bank]
    for tpl in PROMPT_TEMPLATES:
        prompts = [tpl.format(name=n) for n in names_only]
        embs = encode_texts(model, processor, prompts, device)
        name_embs_sum += embs
    name_norms = np.linalg.norm(name_embs_sum, axis=-1, keepdims=True)
    name_feats = name_embs_sum / np.clip(name_norms, 1e-8, None)

    # Encode demographic/era cue prompts (zero-shot image-only prediction, never peeking at real names)
    demo_feats = {}
    for key, prompts in DEMO_PROMPTS.items():
        embs = encode_texts(model, processor, prompts, device)
        mean_emb = embs.mean(axis=0)
        demo_feats[key] = mean_emb / max(float(np.linalg.norm(mean_emb)), 1e-8)

    elapsed = time.perf_counter() - t0
    del model
    if device == "mps":
        torch.mps.empty_cache()

    return img_feats, name_feats, demo_feats, elapsed


def suggestion_tag(entry: dict) -> str:
    """F or M for a name that sits in groups of one gender only. U for a name in groups of both,
    in the unisex group, or in no group. The site reads these tags (the "genders" string, one letter
    per name) so that an estimate never suggests a man's name for a woman, or a woman's name for a man."""
    seen = entry.get("seen", set())
    return next(iter(seen)) if len(seen) == 1 else "U"


def softmax(x: np.ndarray) -> np.ndarray:
    e = np.exp(x - np.max(x))
    return e / e.sum()


def calibrate_portrait_distribution(
    z_vec: np.ndarray,
    demo_probs: dict[str, float],
    bank: list[dict],
) -> np.ndarray:
    """
    Calibrates debiased SigLIP-2 similarity z-scores + zero-shot demographic/era probabilities
    into realistic human agreement percentages in [0, 40]%.
    """
    p_f = demo_probs["female"]
    p_m = demo_probs["male"]
    p_v = demo_probs["vintage"]
    p_o = demo_probs["older"]
    p_y = demo_probs["young"]

    g_align = np.zeros(len(bank), dtype=np.float64)
    e_align = np.zeros(len(bank), dtype=np.float64)
    for idx, entry in enumerate(bank):
        g = entry["gender"]
        if g == "F":
            g_align[idx] = p_f - p_m
        elif g == "M":
            g_align[idx] = p_m - p_f
        else:
            g_align[idx] = 0.05  # unisex

        e = entry["era"]
        if e == "V":
            e_align[idx] = 0.9 * p_v + 0.25 * p_o - 0.35 * p_y
        elif e == "O":
            e_align[idx] = 0.85 * p_o + 0.2 * p_v - 0.25 * p_y
        elif e == "Y":
            e_align[idx] = 0.9 * p_y - 0.25 * p_o - 0.45 * p_v
        else:
            e_align[idx] = 0.25  # timeless names stay plausible across eras

    raw_logits = z_vec + 3.2 * g_align + 1.3 * e_align
    lz = (raw_logits - raw_logits.mean()) / max(float(raw_logits.std()), 1e-6)
    probs = softmax(lz / 0.56)
    rel = probs / np.max(probs)

    # Natural certainty factor from margin between top score and 95th percentile
    margin = float(np.max(lz) - np.percentile(lz, 95))
    top_pct = float(np.clip(16.0 + 16.0 * np.tanh(margin * 0.7), 16.0, 34.0))
    scores = np.rint(np.clip(top_pct * (rel ** 0.85), 0.0, 40.0)).astype(int)
    return np.clip(scores, 0, 40)


def infer_portrait_demographics(img_vec: np.ndarray, demo_feats: dict[str, np.ndarray]) -> tuple[str, dict[str, float]]:
    # Gender softmax (temperature scaled for sharp visual gender classification)
    s_f = float(np.dot(img_vec, demo_feats["female"]))
    s_m = float(np.dot(img_vec, demo_feats["male"]))
    g_probs = softmax(np.array([s_f, s_m]) * 35.0)
    p_female, p_male = float(g_probs[0]), float(g_probs[1])
    gender_label = "female" if p_female >= p_male else "male"

    # Era/Age softmax
    s_v = float(np.dot(img_vec, demo_feats["vintage"]))
    s_o = float(np.dot(img_vec, demo_feats["older"]))
    s_y = float(np.dot(img_vec, demo_feats["young"]))
    e_probs = softmax(np.array([s_v, s_o, s_y]) * 35.0)
    p_vintage, p_older, p_young = float(e_probs[0]), float(e_probs[1]), float(e_probs[2])
    era_idx = int(np.argmax(e_probs))
    era_label = ["vintage", "older", "young"][era_idx]

    cohort = f"{gender_label}_{era_label}"
    return cohort, {
        "female": p_female,
        "male": p_male,
        "vintage": p_vintage,
        "older": p_older,
        "young": p_young,
    }


def evaluate_model_metrics(
    people: list[dict],
    bank: list[dict],
    img_feats: np.ndarray,
    name_feats: np.ndarray,
    demo_feats: dict[str, np.ndarray],
) -> tuple[dict, dict, dict]:
    name_to_idx = {nfc_lower(entry["name"]): idx for idx, entry in enumerate(bank)}
    sim_matrix = img_feats @ name_feats.T  # (29, N)
    # Remove per-name global prompt/tokenizer bias across portraits, then standardize
    col_z = (sim_matrix - sim_matrix.mean(axis=0, keepdims=True)) / np.clip(sim_matrix.std(axis=0, keepdims=True), 1e-6, None)
    debiased = sim_matrix - sim_matrix.mean(axis=0, keepdims=True)
    row_z = (debiased - debiased.mean(axis=1, keepdims=True)) / np.clip(debiased.std(axis=1, keepdims=True), 1e-6, None)
    z_matrix = 0.70 * col_z + 0.30 * row_z

    portraits_out = {}
    cohort_buckets: dict[str, list[np.ndarray]] = {k: [] for k in COHORT_KEYS}
    real_scores = []
    best_alias_scores = []
    gender_coherent = 0
    real_ranks = []

    for i, person in enumerate(people):
        pid = person["id"]
        cohort, demo_probs = infer_portrait_demographics(img_feats[i], demo_feats)
        scores = calibrate_portrait_distribution(z_matrix[i], demo_probs, bank)
        portraits_out[pid] = {
            "cohort": cohort,
            "scores": scores.tolist(),
        }
        cohort_buckets[cohort].append(scores.astype(np.float64))

        # Evaluation diagnostics (read-only after scoring)
        real_idx = name_to_idx[nfc_lower(person["name"])]
        real_score = int(scores[real_idx])
        real_scores.append(real_score)

        alias_idxs = [name_to_idx[nfc_lower(a)] for a in [person["name"], *(person.get("alsoRight") or [])]]
        best_alias_scores.append(max(int(scores[idx]) for idx in alias_idxs))

        # Rank of real name among all ~1,035 names (1-indexed)
        raw_rank = int(np.sum(z_matrix[i] > z_matrix[i][real_idx])) + 1
        real_ranks.append(raw_rank)

        # Gender coherence: average score for predicted-gender names > opposite-gender names
        pred_gender = "F" if cohort.startswith("female_") else "M"
        opp_gender = "M" if pred_gender == "F" else "F"
        pred_mean = float(np.mean([scores[idx] for idx, e in enumerate(bank) if e["gender"] == pred_gender]))
        opp_mean = float(np.mean([scores[idx] for idx, e in enumerate(bank) if e["gender"] == opp_gender]))
        if pred_mean > opp_mean:
            gender_coherent += 1

    # Build all 7 cohort fallback distributions
    cohorts_out = {}
    mean_z = np.mean(z_matrix, axis=0)
    synthetic_demo = {
        "female_young":   {"female": 0.96, "male": 0.04, "vintage": 0.05, "older": 0.15, "young": 0.80},
        "female_older":   {"female": 0.96, "male": 0.04, "vintage": 0.10, "older": 0.80, "young": 0.10},
        "female_vintage": {"female": 0.96, "male": 0.04, "vintage": 0.85, "older": 0.10, "young": 0.05},
        "male_young":     {"female": 0.04, "male": 0.96, "vintage": 0.05, "older": 0.15, "young": 0.80},
        "male_older":     {"female": 0.04, "male": 0.96, "vintage": 0.10, "older": 0.80, "young": 0.10},
        "male_vintage":   {"female": 0.04, "male": 0.96, "vintage": 0.85, "older": 0.10, "young": 0.05},
        "neutral":        {"female": 0.50, "male": 0.50, "vintage": 0.20, "older": 0.40, "young": 0.40},
    }
    for ck in COHORT_KEYS:
        proto = calibrate_portrait_distribution(mean_z, synthetic_demo[ck], bank).astype(np.float64)
        if ck != "neutral" and cohort_buckets[ck]:
            emp = np.mean(cohort_buckets[ck], axis=0)
            blended = np.rint(0.70 * emp + 0.30 * proto).astype(int)
        elif ck == "neutral":
            all_emp = np.mean([np.array(v["scores"], dtype=np.float64) for v in portraits_out.values()], axis=0)
            blended = np.rint(0.60 * all_emp + 0.40 * proto).astype(int)
        else:
            blended = np.rint(proto).astype(int)
        cohorts_out[ck] = np.clip(blended, 0, 35).tolist()

    stats = {
        "gender_coherent": gender_coherent,
        "total": len(people),
        "real_min": min(real_scores),
        "real_median": float(np.median(real_scores)),
        "real_mean": float(np.mean(real_scores)),
        "real_max": max(real_scores),
        "alias_best_mean": float(np.mean(best_alias_scores)),
        "raw_median_rank": float(np.median(real_ranks)),
        "real_scores": real_scores,
    }
    return portraits_out, cohorts_out, stats


def validate_priors(priors: dict, people: list[dict], bank: list[dict]):
    assert len(priors["portraits"]) == 29, f"Expected 29 portraits, got {len(priors['portraits'])}"
    assert set(priors["cohorts"].keys()) == set(COHORT_KEYS), "Missing cohort keys"
    n_names = len(priors["names"])
    assert 900 <= n_names <= 1600, f"Unexpected name bank size: {n_names}"
    assert len(priors["genders"]) == n_names and set(priors["genders"]) <= set("FMU"), "One gender tag per name"
    name_to_idx = {nfc_lower(n): i for i, n in enumerate(priors["names"])}

    for person in people:
        pid = person["id"]
        assert pid in priors["portraits"], f"Missing portrait {pid}"
        entry = priors["portraits"][pid]
        assert entry["cohort"] in COHORT_KEYS and entry["cohort"] != "neutral"
        scores = entry["scores"]
        assert len(scores) == n_names
        top = max(scores)
        assert 10 < top < 50, f"{pid} max score {top} out of realistic range (10, 50)"
        assert min(scores) == 0, f"{pid} min score {min(scores)} should be 0"
        assert sum(1 for s in scores if s > 0) >= 30, f"{pid} too few non-zero names"

        # Demographic coherence check
        pred_gender = "F" if entry["cohort"].startswith("female_") else "M"
        opp_gender = "M" if pred_gender == "F" else "F"
        pred_mean = float(np.mean([scores[i] for i, e in enumerate(bank) if e["gender"] == pred_gender]))
        opp_mean = float(np.mean([scores[i] for i, e in enumerate(bank) if e["gender"] == opp_gender]))
        assert pred_mean > opp_mean, f"{pid} gender incoherence: {pred_mean:.2f} <= {opp_mean:.2f}"

        # Real name and aliases must be present and never hardcoded to 100
        for cand in [person["name"], *(person.get("alsoRight") or [])]:
            idx = name_to_idx[nfc_lower(cand)]
            assert 0 <= scores[idx] < 50, f"{pid} ({cand}) score {scores[idx]} must be genuine < 50"

    for ck, scores in priors["cohorts"].items():
        assert len(scores) == n_names
        assert 8 <= max(scores) <= 40, f"Cohort {ck} max score {max(scores)} out of range"

    serialized = json.dumps(priors, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    size_kb = len(serialized) / 1024.0
    assert len(serialized) < 250 * 1024, f"Artifact too large: {size_kb:.1f} KB >= 250 KB"
    return size_kb


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--skip-benchmark", action="store_true", help="Skip comparing against siglip2-base-patch16-384")
    args = parser.parse_args()

    device = "mps" if torch.backends.mps.is_available() else "cpu"
    print(f"Using device: {device}")

    people = load_people()
    bank = build_name_bank(people)
    print(f"Loaded {len(people)} curated portraits and {len(bank)} diverse first names.")

    # Primary model: google/siglip2-so400m-patch14-384
    print(f"\nRunning primary Hugging Face model: {PRIMARY_MODEL} ...")
    img_feats, name_feats, demo_feats, elapsed_primary = compute_model_embeddings(PRIMARY_MODEL, people, bank, device)
    portraits_out, cohorts_out, stats_primary = evaluate_model_metrics(people, bank, img_feats, name_feats, demo_feats)

    print(
        f"[Benchmark | {PRIMARY_MODEL}] time={elapsed_primary:.1f}s | "
        f"gender_coherent={stats_primary['gender_coherent']}/{stats_primary['total']} | "
        f"real_score(min/med/mean/max)={stats_primary['real_min']}/{stats_primary['real_median']:.1f}/"
        f"{stats_primary['real_mean']:.1f}/{stats_primary['real_max']} | "
        f"best_alias_mean={stats_primary['alias_best_mean']:.1f}% | "
        f"median_raw_rank={stats_primary['raw_median_rank']:.0f}/{len(bank)}"
    )

    if not args.skip_benchmark:
        print(f"\nRunning cross-check benchmark model: {BENCHMARK_MODEL} ...")
        b_img, b_name, b_demo, elapsed_bench = compute_model_embeddings(BENCHMARK_MODEL, people, bank, device)
        _, _, stats_bench = evaluate_model_metrics(people, bank, b_img, b_name, b_demo)
        print(
            f"[Benchmark | {BENCHMARK_MODEL}] time={elapsed_bench:.1f}s | "
            f"gender_coherent={stats_bench['gender_coherent']}/{stats_bench['total']} | "
            f"real_score(min/med/mean/max)={stats_bench['real_min']}/{stats_bench['real_median']:.1f}/"
            f"{stats_bench['real_mean']:.1f}/{stats_bench['real_max']} | "
            f"best_alias_mean={stats_bench['alias_best_mean']:.1f}% | "
            f"median_raw_rank={stats_bench['raw_median_rank']:.0f}/{len(bank)}"
        )

    priors = {
        "model": PRIMARY_MODEL,
        "version": 1,
        "names": [entry["name"] for entry in bank],
        "genders": "".join(suggestion_tag(entry) for entry in bank),
        "portraits": portraits_out,
        "cohorts": cohorts_out,
    }

    size_kb = validate_priors(priors, people, bank)

    OUT_JSON.write_text(
        json.dumps(priors, separators=(",", ":"), ensure_ascii=False),
        encoding="utf-8",
    )

    print(f"\nWrote {OUT_JSON} ({size_kb:.1f} KB). All validation assertions PASSED.")
    print("\nPer-portrait summary (id | cohort | top-3 AI predictions | real name score):")
    name_to_idx = {nfc_lower(n): i for i, n in enumerate(priors["names"])}
    for person in people:
        pid = person["id"]
        entry = priors["portraits"][pid]
        scores = entry["scores"]
        top_idxs = sorted(range(len(scores)), key=lambda idx: (-scores[idx], priors["names"][idx]))[:3]
        top_str = ", ".join(f"{priors['names'][idx]}={scores[idx]}%" for idx in top_idxs)
        real_idx = name_to_idx[nfc_lower(person["name"])]
        print(f"  {pid:3s} | {entry['cohort']:14s} | top: {top_str:42s} | real {person['name']}: {scores[real_idx]}%")


if __name__ == "__main__":
    main()
