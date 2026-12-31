package api

// Parent report strings for the other lessons on the new-tab shelf. The agent keeps only daily counts per skill
// (store/tutor.go), so each line names the skill and how it went, never what the child chose or typed.

// lessonSkills are the lessons besides maths and cooling: the shop for ages 6 to 17, the subjects for 6 to 12.
var lessonSkills = []string{"shop", "reading", "writing", "history", "geography"}

// Each row: what was solved alone, what was practised with help, what is often hard here (about the lesson, not
// about this child), and a question for dinner.
var lessonNotes = map[string]map[string][4]string{
	"count": {
		"en": {"counted a new set of dots and added to it.", "counting and adding one or two.", "keeping count past the plus sign.", "How many spoons will we need if one more person joins us?"},
		"ka": {"წერტილების ახალი ჯგუფი დათვალა და მიუმატა.", "დათვლა და ერთის ან ორის მიმატება.", "პლუსის შემდეგ თვლის გაგრძელება.", "რამდენი კოვზი დაგვჭირდება, თუ კიდევ ერთი ადამიანი შემოგვიერთდება?"},
		"ru": {"пересчитан новый набор точек и прибавлено ещё.", "счёт и прибавление одного-двух.", "не сбиться со счёта после плюса.", "Сколько ложек понадобится, если придёт ещё один человек?"},
	},
	"subtract": {
		"en": {"took five away from a new number.", "counting back five steps.", "keeping track of the steps backwards.", "If there are 12 plums and we eat 5, how can you check what is left?"},
		"ka": {"ახალ რიცხვს ხუთი გამოაკლო.", "ხუთი ნაბიჯით უკან დათვლა.", "უკან ნაბიჯების თვლა.", "თუ 12 ქლიავია და 5 შევჭამეთ, როგორ შეამოწმებ, რამდენი დარჩა?"},
		"ru": {"от нового числа отнято пять.", "счёт назад на пять шагов.", "не сбиться, считая назад.", "Если слив 12, а съели 5, как проверить, сколько осталось?"},
	},
	"groups": {
		"en": {"found the size of equal groups in a new equation.", "undoing steps to find equal groups.", "choosing which step to undo first.", "How would we share the washing-up or a bag of nuts fairly, with some set aside?"},
		"ka": {"ახალ განტოლებაში თანაბარი ჯგუფის ზომა იპოვა.", "ნაბიჯების უკუსვლით თანაბარი ჯგუფების პოვნა.", "იმის არჩევა, რომელი ნაბიჯი გააუქმოს პირველად.", "როგორ გავინაწილებდით თხილის პარკს თანაბრად, თუ რამდენიმეს ცალკე გადავდებთ?"},
		"ru": {"найден размер равных групп в новом уравнении.", "поиск равных групп обратными действиями.", "выбрать, какое действие отменять первым.", "Как поровну разделить пакет орехов, если несколько отложить?"},
	},
	"brackets": {
		"en": {"solved a new equation with brackets.", "treating the bracket as one group first.", "seeing the bracket as a single quantity.", "Three people each want bread and cheese: how many ways can we count what to buy?"},
		"ka": {"ფრჩხილებიანი ახალი განტოლება ამოხსნა.", "ჯერ ფრჩხილის ერთ მთლიანობად აღება.", "ფრჩხილის ერთ სიდიდედ დანახვა.", "სამ ადამიანს პური და ყველი უნდა: რამდენნაირად შეგვიძლია დავთვალოთ, რა ვიყიდოთ?"},
		"ru": {"решено новое уравнение со скобками.", "сначала принять скобку за одну группу.", "увидеть в скобке одно целое.", "Троим нужны хлеб и сыр: сколькими способами можно посчитать покупку?"},
	},
	"equation": {
		"en": {"solved a new equation with the unknown on both sides.", "gathering the unknown on one side.", "doing the same to both sides.", "When are two different price offers worth the same?"},
		"ka": {"ახალი განტოლება ამოხსნა, სადაც უცნობი ორივე მხარესაა.", "უცნობის ერთ მხარეს შეგროვება.", "ორივე მხარეს ერთი და იმავე მოქმედების შესრულება.", "როდის ღირს ორი სხვადასხვა შეთავაზება ერთნაირად?"},
		"ru": {"решено новое уравнение с неизвестным в обеих частях.", "собрать неизвестное в одной части.", "делать одно и то же с обеими частями.", "Когда два разных предложения о цене обходятся одинаково?"},
	},
	"shop": {
		"en": {"chose the better bag in a new case, by use and price.", "comparing bags by price per item and by need.", "seeing that a low price per apple is not always the lowest cost for the family.", "What do we buy in big packs, and do we use it all?"},
		"ka": {"ახალ შემთხვევაში უკეთესი შეკვრა აირჩია ფასისა და საჭიროების მიხედვით.", "შეკვრების შედარება ერთეულის ფასითა და საჭიროებით.", "იმის დანახვა, რომ ერთი ვაშლის დაბალი ფასი ყოველთვის არ ნიშნავს ოჯახისთვის ნაკლებ ხარჯს.", "რას ვყიდულობთ დიდი შეკვრით და ვიყენებთ თუ არა ბოლომდე?"},
		"ru": {"в новом случае выбран лучший пакет: по цене и по нужному количеству.", "сравнение пакетов по цене за штуку и по нужному количеству.", "увидеть, что низкая цена за яблоко не всегда означает меньшую трату для семьи.", "Что мы покупаем большими упаковками и всё ли используем?"},
	},
	"reading": {
		"en": {"read a feeling or a plan from what a character did.", "finding the words that support an idea.", "giving the evidence from the text.", "Tell us about someone today: what did they do, and what might they have felt?"},
		"ka": {"პერსონაჟის მოქმედებიდან მისი გრძნობა ან განზრახვა ამოიცნო.", "აზრის დამადასტურებელი სიტყვების პოვნა.", "ტექსტიდან საბუთის მოყვანა.", "მოგვიყევი ვინმეზე დღეს: რა გააკეთა და რას შეიძლებოდა გრძნობდა?"},
		"ru": {"по поступкам героя понято его чувство или намерение.", "поиск слов, подтверждающих мысль.", "подтверждать мысль словами из текста.", "Расскажи о ком-нибудь сегодня: что он делал и что мог чувствовать?"},
	},
	"writing": {
		"en": {"picked the sentence that shows instead of telling.", "spotting details a reader can see or hear.", "choosing a detail over a stronger adjective.", "Describe our supper without the word “good”. What can you see, hear or smell?"},
		"ka": {"აირჩია წინადადება, რომელიც აჩვენებს და არა მხოლოდ ამბობს.", "დასანახი და გასაგონი დეტალების შემჩნევა.", "ძლიერი ზედსართავის ნაცვლად დეტალის არჩევა.", "აღწერე ჩვენი ვახშამი სიტყვა „კარგის“ გარეშე. რას ხედავ, რა გესმის და რისი სუნი გცემს?"},
		"ru": {"выбрано предложение, которое показывает, а не называет.", "замечать детали, которые можно увидеть или услышать.", "выбрать деталь вместо усиливающего слова.", "Опиши наш ужин без слова «вкусно». Что видно, слышно, чем пахнет?"},
	},
	"history": {
		"en": {"chose the clue made closest to the event.", "weighing who saw what, and when.", "preferring a witness to an exciting story.", "What happened in our family before you were born, and how do we know?"},
		"ka": {"აირჩია წყარო, რომელიც მოვლენასთან ყველაზე ახლოს შეიქმნა.", "იმის აწონა, ვინ რა ნახა და როდის.", "საინტერესო ამბავზე მეტად თვითმხილველის ნდობა.", "რა მოხდა ჩვენს ოჯახში შენს დაბადებამდე და საიდან ვიცით?"},
		"ru": {"выбрано свидетельство, самое близкое по времени к событию.", "взвешивать, кто что видел и когда.", "предпочесть очевидца увлекательному рассказу.", "Что было в нашей семье до твоего рождения и откуда мы это знаем?"},
	},
	"geography": {
		"en": {"chose a place by its land and water.", "reading how land and water affect a choice.", "weighing closeness against danger.", "Why do you think our town or village grew where it did?"},
		"ka": {"ადგილი რელიეფისა და წყლის მიხედვით აირჩია.", "იმის გაგება, როგორ მოქმედებს მიწა და წყალი არჩევანზე.", "სიახლოვისა და საფრთხის შედარება.", "როგორ ფიქრობ, რატომ გაჩნდა ჩვენი ქალაქი ან სოფელი სწორედ აქ?"},
		"ru": {"место выбрано с учётом рельефа и воды.", "понимать, как земля и вода влияют на выбор.", "взвешивать близость и опасность.", "Как ты думаешь, почему наш город или село выросли именно здесь?"},
	},
}

var lessonLabels = map[string]map[string]string{
	"skill_shop":      {"en": "Everyday choice: price and need", "ka": "ყოველდღიური არჩევანი: ფასი და საჭიროება", "ru": "Повседневный выбор: цена и нужное количество"},
	"skill_reading":   {"en": "Reading: clues in a story", "ka": "კითხვა: მინიშნებები ამბავში", "ru": "Чтение: подсказки в тексте"},
	"skill_writing":   {"en": "Writing: show, don’t tell", "ka": "წერა: აჩვენე, ნუ იტყვი", "ru": "Письмо: показать, а не назвать"},
	"skill_history":   {"en": "History: weighing evidence", "ka": "ისტორია: წყაროების შეფასება", "ru": "История: оценка свидетельств"},
	"skill_geography": {"en": "Geography: land, water and choices", "ka": "გეოგრაფია: მიწა, წყალი და არჩევანი", "ru": "География: земля, вода и выбор"},
	"lessonSolo":      {"en": "Solved alone, first try:", "ka": "დამოუკიდებლად, პირველივე ცდაზე:", "ru": "Решено самостоятельно с первой попытки:"},
	"lessonHelped":    {"en": "Practised with help, not yet solved alone on a first try:", "ka": "ივარჯიშა დახმარებით, დამოუკიდებლად პირველივე ცდაზე ჯერ არ ამოუხსნია:", "ru": "Тренировка с помощью, самостоятельно с первой попытки пока не решено:"},
	"lessonHard":      {"en": "Often the hard part here:", "ka": "აქ ხშირად რთულია:", "ru": "Что здесь часто бывает трудно:"},
	"lessonDinner":    {"en": "A question for dinner:", "ka": "კითხვა ვახშმისთვის:", "ru": "Вопрос за ужином:"},
}

func init() {
	for key, v := range lessonLabels {
		strs[key] = v
	}
	for skill, langs := range lessonNotes {
		for i, part := range []string{"learned_", "practised_", "hard_", "dinner_"} {
			row := map[string]string{}
			for lang, text := range langs {
				row[lang] = text[i]
			}
			strs[part+skill] = row
		}
	}
}
