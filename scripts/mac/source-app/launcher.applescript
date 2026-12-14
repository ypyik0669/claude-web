-- "Claude Web (源码).app": opens Claude Web from a checkout and builds it first only when a source changed since the
-- last build. launch.sh (install.sh copies it into Resources with the checkout's path) does the steps; this part talks
-- to the user: a progress window while it builds (Stop leaves the build running and opens nothing), an alert when
-- something is wrong. The words follow the language the app itself shows (launch.sh lang): Chinese or English.
-- It has no place in the Dock (install.sh sets LSUIElement), so it activates itself before each window it shows.

on run
	set sh to "/bin/bash " & quoted form of (POSIX path of (path to resource "launch.sh")) & " "
	set zh to false
	try
		set zh to (do shell script sh & "lang") is "zh"
	end try
	try
		set state to do shell script sh & "status"
		if state is "deps" then
			if not my askDeps(zh, sh) then return
			set state to do shell script sh & "status"
			if state is "deps" then set state to "build" -- Electron itself is missing: the open below says so
		end if
		if state is "build" then
			do shell script sh & "start"
			set state to "building"
		end if
		if state is "building" then
			if not my waitForBuild(zh, sh) then return
		end if
		do shell script sh & "open"
	on error msg number n
		if n is -128 then return
		activate
		display alert (my tx(zh, "Claude Web 打不开", "Claude Web can't open")) message msg as critical
	end try
end run

on waitForBuild(zh, sh)
	activate
	set progress total steps to -1
	set progress completed steps to 0
	set progress description to my tx(zh, "代码有改动，正在编译 Claude Web…", "The code changed — building Claude Web…")
	set progress additional description to my tx(zh, "大约一分钟，编译好会自动打开", "About a minute; it opens when it's done")
	set started to current date
	repeat
		set p to do shell script sh & "progress"
		if p does not start with "building" then exit repeat
		set lastLine to ""
		if (length of p) > 9 then set lastLine to text 10 thru -1 of p
		set secs to ((current date) - started) as text
		set progress additional description to my tx(zh, "已用 " & secs & " 秒 · ", secs & "s · ") & lastLine
		delay 0.5
	end repeat
	if p is "ok" then return true
	set logPath to do shell script sh & "log"
	set openB to my tx(zh, "打开日志", "Open Log")
	set msg to my tx(zh, "日志：", "Log: ") & logPath & return & return & (do shell script sh & "tail")
	activate
	set b to button returned of (display alert (my tx(zh, "Claude Web 编译失败", "Claude Web didn't build")) message msg as critical buttons {openB, my tx(zh, "好", "OK")} default button 2)
	if b is openB then do shell script "open -a Console " & quoted form of logPath
	return false
end waitForBuild

on askDeps(zh, sh)
	set cmd to do shell script sh & "deps-command"
	set copyB to my tx(zh, "拷贝命令", "Copy Command")
	set msg to my tx(zh, "装好的包和 package-lock.json 对不上（拉了新代码后依赖变了，或者 Electron 没装完）。先在终端里运行下面这行，再打开 Claude Web：", "The installed packages don't match package-lock.json (new code changed the dependencies, or Electron isn't fully installed). Run this in Terminal first, then open Claude Web again:") & return & return & cmd
	activate
	set b to button returned of (display alert (my tx(zh, "依赖要更新", "Dependencies need an update")) message msg buttons {my tx(zh, "照样打开", "Open Anyway"), copyB} default button 2)
	if b is copyB then
		set the clipboard to cmd
		return false
	end if
	do shell script sh & "ack"
	return true
end askDeps

on tx(zh, a, b)
	if zh then return a
	return b
end tx
